import assert from 'node:assert/strict'
import { median, percentile, round } from '../measure.mjs'
import { checkElapsed } from '../clock.mjs'

export function regression(name,previous,current) {
  assert.equal(previous.length,2)
  assert.equal(current.length,2)
  const raw=current.map((n,i)=>100*(n/previous[i]-1))
  const changes=raw.map(round)
  // Evaluate before rounding. Equality at exactly five percent is allowed.
  const alert=current.every((n,i)=>name==='rps'?100*n<95*previous[i]:100*n>105*previous[i])
  return {alert,stats:{A:round(median(previous)),B:round(median(current)),changes,delta:round(median(changes))}}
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
    assert.equal(build.engine,engine)
    assert.deepEqual(check,{catalog:100,queries:6,users:4,changedAndRestored:true})
    assert.equal(forms.length,6)
    for(const [i,form] of forms.entries()){
      assert.equal(form.javaScriptEnabled,i>=3)
      assert.equal(form.stored,i<3?'7':'3')
      assert.equal(form.value,[form.stored,'0','abc'][i%3])
      assert.equal(form.status,i%3?422:
        i>=3&&build.routes['/cart'].mode==='full'?200:303)
    }
    assert.equal(Object.keys(transfer).length,4)
    for(const [route,v] of Object.entries(transfer)){
      assert(v.clicked&&v.scripts>0)
      assert.equal(v.js,build.routes[route].js)
      assert(v.html>v.inline&&v.inline>0)
      if(version==='B'){
        assert.deepEqual(build.routes[route].widgets,['Counter'])
        const prior=report.apps['A-'+engine].transfer[route]
        assert(v.js<=prior.js && v.inline<=prior.inline,'Initial payload increased on '+route)
      }
    }
    assert.equal(writes.windows.length,3)
    for(const [i,w] of [writes.warmup,...writes.windows].entries()){
      assert.equal(w.rows.length,i?config.posts:config.warmPosts)
      for(const [j,[value,status,stored,elapsed]] of w.rows.entries()){
        assert.equal(value,['7','0','3','abc'][j%4])
        assert.equal(status,j%2?422:303)
        assert.equal(stored,j%4<2?7:3)
        assert(elapsed>0)
        posts++
        if(status===303)extraGets++
      }
      interval(w)
      for(const [name,status] of [['valid',303],['invalid',422]]){
        const times=w.rows.filter(r=>r[1]===status).map(r=>r[3])
        assert.deepEqual(w[name],{count:times.length,p50:percentile(times,50),p95:percentile(times,95),p99:percentile(times,99)})
      }
      assert.equal(w.requests,w.rows.length*1.5)
    }
  }
  for(const [i,row] of report.reads.entries()){
    assert.deepEqual(row.case,plan[i])
    const {windows,stats,before,after,clients,warmup}=row.sample
    assert.equal(clients,row.case.clients)
    assert.equal(windows.length,config.windows)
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
      assert.deepEqual(Object.keys(w.routes),['catalog','search','signedIn','anonymous','cart'])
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
