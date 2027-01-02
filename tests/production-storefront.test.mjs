import assert from 'node:assert/strict'
import test from 'node:test'
import { aggregate, step } from './production/storefront/read.mjs'
import { regression, schedule, settings, routeCosts, checkMix, matchBuild, checkTimeline, checkPlacement } from './production/storefront/report.mjs'

test('the performance gate uses unrounded, paired changes in both orders',()=>{
  const a=[100,200]
  assert(!regression('rps',a,[95,190]).alert)
  assert(!regression('p95',a,[105,210]).alert)
  // Float multiplication rounds these exact 5% changes to the wrong side.
  assert(!regression('p95',[.38,.76],[.399,.798]).alert)
  assert(!regression('rps',[.02,.04],[.019,.038]).alert)
  assert(regression('p95',[.38,.76],[.39900001,.79800001]).alert)
  assert(regression('rps',[.02,.04],[.01899999,.03799999]).alert)
  assert(!regression('cpuUs',a,[124,199]).alert)
  assert(!regression('rps',a,[92,211]).alert)
  assert(regression('rps',a,[94.9999,189.9999]).alert)
  assert(regression('p99',a,[105.0001,210.0001]).alert)
  assert.deepEqual(regression('rps',a,[110,160]).stats.changes,[10,-20])
  assert.throws(()=>regression('cpuUs',a,[107]))
})

test('the storefront uses 100 distinct catalog pages and both private accounts per cycle',()=>{
  const entries=Array.from({length:200},(_,i)=>step(i))
  const counts=[0,1,2,3,4].map(kind=>entries.filter(([k])=>k===kind).length)
  assert.deepEqual(counts,[100,40,20,20,20])
  assert.deepEqual(new Set(entries.filter(([k])=>k===0).map(([,p])=>p)),
    new Set(Array.from({length:100},(_,i)=>'/catalog/'+(i+1))))
  for(const id of ['violet','fern'])assert.equal(entries.filter(e=>e[4]===id).length,10)
  for(let i=0;i<200;i++)assert.deepEqual(step(i),step(i+200))
})

test('each runtime has its own balanced comparison on all three loads',()=>{
  const config=settings()
  assert.equal(config.warmMs,2000)
  assert.equal(config.windows*config.ms,30000)
  const plan=schedule(config)
  assert.equal(plan.length,24)
  for(const clients of [1,12,48])for(const engine of ['blood','standalone']){
    const cases=plan.filter(p=>p.clients===clients&&p.engine===engine)
    assert.equal(cases.map(p=>p.version).join(''),'ABBA')
  }
})

test('count final in-flight reads and reject empty windows',()=>{
  const rows=[{values:[
    0,0,300,1000,1000,1200,
    0,0,200,2000,3000,1400,
    0,1,200,5000,1003000,500,
    1,0,100,300,1003600,200
  ]}]
  const [a,b]=aggregate(rows,1000,2)
  assert.equal(a.requests,3)
  assert.equal(a.elapsedMs,1003)
  assert.equal(a.p50,2)
  assert.equal(a.p95,5)
  assert.equal(a.routes.catalog.requests,2)
  assert.equal(a.routes.catalog.bytes,2600)
  assert.equal(a.routes.search.requests,1)
  assert.equal(b.requests,1)
  assert.equal(b.p95,.3)
  assert.equal(b.elapsedMs,1000)
  assert.throws(()=>aggregate(rows,1000,3),/No requests/)
})

// Even a fast overall result can hide a slower private route. Compare each
// endpoint inside its own client count, never across machines or orders.
function latencyCases(){
  const trials=[]
  for (const order of ['AB','BA']) for (const version of order){
    const baseline=order==='AB'?1:2
    const p95=version==='A'?baseline:baseline*1.06
    trials.push({case:{version,order,engine:'blood',clients:12},
      sample:{windows:[0.1,p95,4].map(n=>({routes:{
        signedIn:{requests:100,p95:n}, anonymous:{requests:100,p95:baseline}
      }}))}})
  }
  return trials
}

test('route checks detect repeated private tail costs independently of aggregate throughput',()=>{
  const cells=latencyCases()
  assert.deepEqual(routeCosts(cells,'signedIn'),
    {alert:true,stats:{A:1.5,B:1.59,changes:[6,6],delta:6}})
  assert.equal(routeCosts(cells,'anonymous').alert,false)
  cells[2].sample.windows[1].routes.signedIn.p95=2.1
  assert.equal(routeCosts(cells,'signedIn').alert,false)
  assert.throws(()=>routeCosts(cells.slice(0,3),'signedIn'))
  cells[1].sample.windows[1].routes.signedIn.requests=0
  assert.throws(()=>routeCosts(cells,'signedIn'))
  const mixed=latencyCases()
  mixed[3].case.clients=48
  assert.throws(()=>routeCosts(mixed,'signedIn'))
  mixed[3].case.clients=12
  mixed[0].case.engine='standalone'
  assert.throws(()=>routeCosts(mixed,'signedIn'))
  assert.throws(()=>routeCosts(latencyCases().reverse(),'signedIn'))
})

test('trial times reject overlapping processes and an incomplete final window',()=>{
  const stamp=n=>new Date(100000+n).toISOString()
  const row=n=>({started:stamp(n),sample:{warmup:{elapsedMs:2000},wallMs:30000}})
  const report={started:stamp(0),interval:{start:stamp(-1),finish:stamp(72000)},
    config:{idleMs:2000},reads:[row(0),row(36000)]}
  checkTimeline(report)
  for(const invalid of [-1,0,30000,35000,37000,72000]){
    report.reads[1]=row(invalid)
    assert.throws(()=>checkTimeline(report))
  }
  report.reads[1]=row(36000)
  report.reads[0].started='not a timestamp'
  assert.throws(()=>checkTimeline(report))
})

test('the mix check accounts for incomplete cycles on every client',()=>{
  const names=['catalog','search','signedIn','anonymous','cart']
  for(const clients of [1,12,48]) for(const count of [1,3,5,7,9,10,55,113]){
    const totals=Object.fromEntries(names.map(k=>[k,{requests:0}]))
    for(let i=0;i<clients;i++)
      for(let j=0;j<count;j++)totals[names[step((i*11+j)%200)[0]]].requests++
    checkMix({requests:clients*count,routes:totals},clients)
  }
  const counts=[5000,2000,1000,1000,1000]
  const routes=Object.fromEntries(names.map((name,i)=>[name,{requests:counts[i]}]))
  checkMix({requests:10000,routes},48)
  routes.anonymous.requests+=1000
  routes.signedIn.requests=0
  assert.throws(()=>checkMix({requests:10000,routes},48))
})

test('reject the wrong control placement before measuring the storefront',()=>{
  const paths=['/account','/cart','/catalog/[page]','/search']
  const previous={source:'shop',engine:'blood',sdk:'prior',routes:Object.fromEntries(
    paths.map(path=>[path,{mode:'full',widgets:[],js:100,paths:['/all.js']}]))}
  const current={...previous,sdk:'new',routes:Object.fromEntries(
    paths.map(path=>[path,{mode:'islands',widgets:['Counter'],js:80,paths:['/counter.js']}]))}
  checkPlacement('layout',previous,current)
  for(const breakBuild of [
    b=>b.source='changed',b=>b.engine='standalone',b=>b.sdk='prior',b=>delete b.routes['/cart'],
    b=>b.routes['/account'].mode='full',b=>b.routes['/search'].widgets=[],
    b=>b.routes['/cart'].js=101,b=>b.routes['/catalog/[page]'].widgets.push('Other')
  ]){
    const bad=structuredClone(current)
    breakBuild(bad)
    for(const position of ['page','layout'])assert.throws(()=>checkPlacement(position,previous,bad))
  }
  current.routes['/cart'].paths=['/other-counter.js']
  checkPlacement('page',previous,current)
  assert.throws(()=>checkPlacement('layout',previous,current),/reuse the shared Counter bundle/)
  current.routes['/account'].mode='full'
  assert.throws(()=>checkPlacement('layout',previous,current),/blood layout \/account must isolate Counter/)
})

test('a storefront comparison cannot substitute a different package, host or control position',()=>{
  const input={version:'sdk',sdk:'pack',host:'host',source:'src',build:'id',binary:'bytes',routes:{'/cart':{js:42}}}
  const app={build:{...input,engine:'standalone',flags:['build','--standalone','--offline','--no-prerender']}}
  matchBuild(app.build,input,'B','standalone')
  for(const key of ['version','sdk','host','source','build','binary','routes'])
    assert.throws(()=>matchBuild({...app.build,[key]:'different'},input,'B','standalone'))
  assert.throws(()=>matchBuild({...app.build,flags:['build']},input,'B','standalone'))
  assert.throws(()=>matchBuild(app.build,input,'A','standalone'))
  assert.throws(()=>matchBuild(app.build,input,'B','blood'))
})
