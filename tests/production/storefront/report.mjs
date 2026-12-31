import assert from 'node:assert/strict'
import { median, percentile, round } from '../measure.mjs'
import { checkElapsed } from '../clock.mjs'

// Evaluate before rounding. Equality at exactly five percent is allowed.
export function overBudget(name,previous,current) {
  const limit=(name==='rps'?95:105)*previous
  const gap=name==='rps'?limit-100*current:100*current-limit
  // Multiplication of recorded decimals can drift on both sides of
  // equality, e.g. 0.399 * 100 > 0.38 * 105. Allow only that roundoff.
  return gap>2*Number.EPSILON*limit
}

export function regression(name,previous,current) {
  assert.equal(previous.length,2)
  assert.equal(current.length,2)
  const raw=current.map((n,i)=>100*(n/previous[i]-1))
  const changes=raw.map(round)
  const alert=current.every((n,i)=>overBudget(name,previous[i],n))
  return {alert,stats:{A:round(median(previous)),B:round(median(current)),changes,delta:round(median(changes))}}
}

const mix={catalog:5,search:2,signedIn:1,anonymous:1,cart:1}

// Every client advances through ten reads in a fixed cycle. Any window
// can begin and end in that cycle. The maximum error from k/10 is k(10-k)/10
// requests per client, even when those partial cycles start at different offsets.
export function checkMix(window,clients) {
  assert.deepEqual(Object.keys(window.routes),Object.keys(mix))
  for (const [kind,k] of Object.entries(mix)) {
    const {requests}=window.routes[kind]
    assert(Number.isSafeInteger(requests)&&requests>=0)
    assert(Math.abs(10*requests-k*window.requests)<=k*(10-k)*clients,'Changed traffic mix for '+kind)
  }
}

// Reject the wrong fixture before launching a browser or spending a full
// run on a page with full hydration. Still measure the actual browser bytes.
const expectedRoutes=['/account','/cart','/catalog/[page]','/search']
export function checkPlacement(position,baseline,current) {
  assert(['layout','page'].includes(position))
  assert.equal(current.source,baseline.source,'The two builds use different storefront sources')
  assert.equal(current.engine,baseline.engine)
  assert.notEqual(current.sdk,baseline.sdk,'Expected two different storefront SDKs')
  for(const build of [baseline,current])assert.deepEqual(Object.keys(build.routes).sort(),expectedRoutes)
  for(const path of expectedRoutes){
    const route=current.routes[path]
    const where=current.engine+' '+position+' '+path
    assert.equal(route.mode,'islands',where+' must isolate Counter before starting load')
    assert.deepEqual(route.widgets,['Counter'],where+' needs exactly one Counter')
    assert(route.js>0&&route.js<=baseline.routes[path].js,where+' changed the initial JavaScript budget')
    if(position==='layout')assert.deepEqual(route.paths,current.routes['/catalog/[page]'].paths,
      where+' must reuse the shared Counter bundle')
  }
}

function checkEngine(build,version,engine) {
  assert.equal(build.engine,engine)
  assert(['A','B'].includes(version))
  assert(['blood','standalone'].includes(engine))
  const flags=['build']
  if(engine==='standalone'){
    flags.push('--standalone','--offline')
    if(version==='B')flags.push('--no-prerender')
  }
  assert.deepEqual(build.flags,flags)
}

export function matchBuild(build,expected,version,engine) {
  checkEngine(build,version,engine)
  for(const field of ['version','sdk','source','build'])assert.equal(build[field],expected[field],field)
  assert.deepEqual(build.routes,expected.routes)
  if(engine==='standalone') {
    assert.equal(build.host,expected.host,'host')
    assert.equal(build.binary,expected.binary,'executable')
  }
}

// A trial starts after the server is ready. Its warmup, sampled workload
// and two idle waits must fit before the next trial or the end of the run.
export function checkTimeline(report) {
  const begin=Date.parse(report.started),end=Date.parse(report.interval.finish)
  assert(begin>=Date.parse(report.interval.start)&&begin<end)
  for(const [i,row] of report.reads.entries()){
    const start=Date.parse(row.started)
    const stop=i+1===report.reads.length?end:Date.parse(report.reads[i+1].started)
    const span=2*report.config.idleMs+row.sample.warmup.elapsedMs+row.sample.wallMs
    // Same clock allowance as the independent check of the measured interval.
    assert(start>=begin&&stop>start&&stop-start>=span-50,'Overlapping or truncated trial '+i)
  }
}

// Take a median of three measured windows per process. Compare like
// endpoints between fresh processes in each order. A pilot cannot qualify.
export function routeCosts(group,kind) {
  assert(Object.hasOwn(mix,kind))
  assert.equal(group.length,4)
  const {engine,clients}=group[0].case
  const pattern=['AB','AB','BA','BA']
  const series=group.map(({case:trial,sample},i)=>{
    assert.deepEqual(trial,{engine,clients,version:'ABBA'[i],order:pattern[i]})
    assert.equal(sample.windows.length,3)
    return median(sample.windows.map(({routes})=>{
      const r=routes[kind]
      assert(r.requests>0&&Number.isFinite(r.p95)&&r.p95>0,'Missing route sample for '+kind)
      return r.p95
    }))
  })
  return regression('p95',[series[0],series[3]],[series[1],series[2]])
}

// Keep the raw comparison schema stable so previous results can be
// rechecked. A new route alert never overrides a whole-server alert.
export function byRoute(report) {
  assert.equal(report.pilot,false)
  const result=[]
  for(const engine of report.config.engines)for(const clients of report.config.clients) {
    const group=report.reads.filter(r=>r.case.engine===engine&&r.case.clients===clients)
    for(const kind of Object.keys(mix))result.push({engine,clients,kind,...routeCosts(group,kind)})
  }
  return result
}

function interval(row) {
  const {start,finish,begin,end,elapsedMs,wallMs,samplingMs}=row
  assert.equal(elapsedMs,round(end-begin))
  assert.equal(wallMs,Date.parse(finish)-Date.parse(start))
  assert.equal(samplingMs.length,2)
  assert(samplingMs.every(ms=>ms>=0&&ms<=1))
  checkElapsed(elapsedMs,wallMs,{start,finish},50)
}

function distribution(stats){
  assert(Number.isSafeInteger(stats.requests)&&stats.requests>0)
  assert(Number.isSafeInteger(stats.bytes)&&stats.bytes>0)
  assert(stats.p50>0&&stats.p50<=stats.p95&&stats.p95<=stats.p99&&Number.isFinite(stats.p99))
  assert(stats.headersP95>0&&stats.headersP95<=stats.p95)
}

export function settings(pilot=false) {
  return {
    clients:[1,12,48],engines:['blood','standalone'],orders:['AB','BA'],windows:3,
    warmMs:pilot?250:2000,ms:pilot?500:10000,idleMs:pilot?150:2000,
    posts:pilot?8:200,warmPosts:pilot?4:20
  }
}

export function schedule(config) {
  const plan=[]
  for(const order of config.orders){
    const clients=order==='AB'?config.clients:[...config.clients].reverse()
    for(const n of clients){
      for(const engine of order==='AB'?config.engines:[...config.engines].reverse()){
        for(const version of order)plan.push({engine,clients:n,version,order})
      }
    }
  }
  return plan
}

export function checkWrites(writes,config) {
  let posts=0,extraGets=0,previous
  assert.equal(writes.windows.length,3)
  for(const [i,w] of [writes.warmup,...writes.windows].entries()){
    assert.equal(w.rows.length,i?config.posts:config.warmPosts)
    let spent=0
    for(const [j,[value,status,stored,elapsed]] of w.rows.entries()){
      assert.equal(value,['7','0','3','abc'][j%4])
      assert.equal(status,j%2?422:303)
      assert.equal(stored,j%4<2?7:3)
      assert(Number.isFinite(elapsed)&&elapsed>0)
      spent+=elapsed
      posts++
      if(status===303)extraGets++
    }
    interval(w)
    // Durations are rounded per request to the nearest microsecond.
    assert(spent<=w.elapsedMs+(1+w.rows.length)/1000,'Truncated form window')
    if(previous)assert(w.begin>=previous.end&&Date.parse(w.start)>=Date.parse(previous.finish),'Overlapping forms')
    previous=w
    for(const [name,status] of [['valid',303],['invalid',422]]){
      const times=w.rows.filter(r=>r[1]===status).map(r=>r[3])
      assert.deepEqual(w[name],{count:times.length,p50:percentile(times,50),p95:percentile(times,95),p99:percentile(times,99)})
    }
    assert.equal(w.requests,w.rows.length*1.5)
  }
  return {posts,extraGets}
}

// Keep measured, warm, live-check and browser counts separate. Only use the
// exact full plan for a comparison. Never pool percentiles across clients.
export function summarize(report) {
  assert.equal(typeof report.pilot,'boolean')
  interval(report.interval)
  assert.match(report.machine.commit,/^[0-9a-f]{40}$/)
  const config=settings(report.pilot)
  assert.deepEqual(report.config,config)
  assert(['layout','page'].includes(report.position))
  const plan=schedule(config)
  assert.equal(report.reads.length,plan.length)
  checkTimeline(report)
  let reads=0,warm=0,posts=0,extraGets=0
  for(const engine of config.engines) for(const version of ['A','B']){
    const id=version+'-'+engine
    const {check,forms,transfer,build,writes}=report.apps[id]
    assert.match(build.source,/^[a-f0-9]{64}$/)
    assert.match(build.sdk,/^sha512-[a-zA-Z0-9+/]{86}==$/)
    assert.equal(build.sdk,report.apps[version+'-blood'].build.sdk)
    assert.equal(build.version,report.apps[version+'-blood'].build.version)
    if(engine==='standalone'){
      assert.match(build.binary,/^[a-f0-9]{64}$/)
      assert.match(build.host,/^[a-f0-9]{64}$/)
    }
    assert.equal(build.source,report.apps['A-blood'].build.source)
    checkEngine(build,version,engine)
    assert.match(build.build,/^[a-f0-9]{16}$/)
    assert(typeof build.version==='string'&&build.version)
    assert(Number.isFinite(build.ms)&&build.ms>0)
    if(version==='B')assert.notEqual(build.sdk,report.apps['A-'+engine].build.sdk)
    const regular=report.apps[version+'-blood']
    assert.equal(build.build,regular.build.build)
    assert.deepEqual(build.routes,regular.build.routes)
    assert.deepEqual(transfer,regular.transfer)
    assert.deepEqual(check,{catalog:100,queries:6,users:4,changedAndRestored:true})
    assert.equal(forms.length,6)
    for(const [i,form] of forms.entries()){
      assert.equal(form.javaScriptEnabled,i>=3)
      assert.equal(form.stored,i<3?'7':'3')
      assert.equal(form.value,[form.stored,'0','abc'][i%3])
      assert.equal(form.status,i%3?422:
        i>=3&&build.routes['/cart'].mode==='full'?200:303)
    }
    assert.deepEqual(Object.keys(transfer).sort(),expectedRoutes)
    assert.deepEqual(Object.keys(build.routes).sort(),expectedRoutes)
    for(const [route,v] of Object.entries(transfer)){
      assert.equal(v.clicked,true)
      assert.equal(v.scripts,build.routes[route].files)
      assert.equal(v.scripts,build.routes[route].paths.length)
      assert([v.scripts,v.js,v.html,v.inline].every(n=>Number.isSafeInteger(n)&&n>0))
      assert.equal(v.js,build.routes[route].js)
      assert(v.html>v.inline&&v.inline>0)
      if(version==='B'){
        assert.deepEqual(build.routes[route].widgets,['Counter'])
        const prior=report.apps['A-'+engine].transfer[route]
        assert(v.js<=prior.js && v.inline<=prior.inline,'Initial payload increased on '+route)
      }
    }
    const result=checkWrites(writes,config)
    posts+=result.posts
    extraGets+=result.extraGets
  }
  for(const [i,row] of report.reads.entries()){
    assert.deepEqual(row.case,plan[i])
    const {windows,stats,before,after,clients,warmup}=row.sample
    assert.equal(clients,row.case.clients)
    assert.equal(windows.length,config.windows)
    for (const snapshot of [row.idle,before,after,row.settled]) {
      assert(Array.isArray(snapshot.pids)&&snapshot.pids.length>0)
      assert(snapshot.pids.every(n=>Number.isSafeInteger(n)&&n>0))
      assert(Number.isFinite(snapshot.cpuMs)&&snapshot.cpuMs>=0)
      assert(Number.isFinite(snapshot.rssMiB)&&snapshot.rssMiB>0)
      assert(Number.isSafeInteger(snapshot.fds)&&snapshot.fds>0)
    }
    assert(after.cpuMs>before.cpuMs)
    assert.deepEqual(before.pids,after.pids)
    assert.deepEqual(before.pids,row.settled.pids)
    assert.deepEqual(before.pids,row.idle.pids)
    assert.equal(row.settledFds,row.settled.fds)
    assert.equal(row.settledMiB,row.settled.rssMiB)
    const {duration,wallMs,elapsedMs,driverCpuMs,over50ms,maxDispatchGap}=row.sample
    checkElapsed(elapsedMs,wallMs,row.case)
    assert(duration>=config.ms*config.windows-1&&duration<=elapsedMs+1)
    assert(driverCpuMs>0&&Number.isFinite(driverCpuMs))
    assert(Number.isSafeInteger(over50ms)&&over50ms>=0&&over50ms<=stats.requests)
    assert(maxDispatchGap>=0&&Number.isFinite(maxDispatchGap))
    for(const [j,w] of [warmup,...windows].entries()){
      assert(w.elapsedMs>=(j?config.ms:config.warmMs))
      distribution(w)
      checkMix(w,clients)
      for(const r of Object.values(w.routes)) {
        if(r.requests===0)assert.deepEqual(r,{requests:0})
        else distribution(r)
      }
      assert.equal(w.bytes,Object.values(w.routes).reduce((n,r)=>n+(r.bytes??0),0))
      assert.equal(w.rps,round(w.requests*1000/w.elapsedMs))
      assert.equal(w.requests,Object.values(w.routes).reduce((n,r)=>n+r.requests,0))
    }
    assert.equal(stats.requests,windows.reduce((n,w)=>n+w.requests,0))
    for(const name of ['p50','p95','p99','headersP95','rps'])assert.equal(stats[name],median(windows.map(w=>w[name])))
    assert.equal(stats.cpuUs,round(1000*(after.cpuMs-before.cpuMs)/stats.requests))
    assert.equal(stats.rssMiB,after.rssMiB)
    assert.equal(stats.fds,after.fds)
    reads+=stats.requests
    warm+=warmup.requests
  }
  const comparison=[],alerts=[]
  for(const engine of config.engines)for(const clients of config.clients){
    const group=report.reads.filter(r=>r.case.engine===engine&&r.case.clients===clients)
    const stats={}
    for(const name of ['rps','p50','p95','p99','cpuUs','rssMiB','fds','readyMs','shutdownMs','settledMiB','settledFds']){
      const series=v=>group.filter(r=>r.case.version===v).map(r=>r.sample.stats[name]??r[name])
      const A=series('A'),B=series('B')
      assert(A.concat(B).every(x=>Number.isFinite(x)&&x>0))
      const result=regression(name,A,B)
      stats[name]=result.stats
      if(result.alert)alerts.push({engine,clients,name,changes:result.stats.changes})
    }
    comparison.push({engine,clients,stats})
  }
  return {reads,warm,posts,extraGets,comparison,alerts}
}
