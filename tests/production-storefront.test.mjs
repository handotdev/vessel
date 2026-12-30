import assert from 'node:assert/strict'
import test from 'node:test'
import { aggregate, step } from './production/storefront/read.mjs'
import { regression, schedule, settings } from './production/storefront/report.mjs'

test('the performance gate uses unrounded, paired changes in both orders',()=>{
  const a=[100,200]
  assert(!regression('rps',a,[95,190]).alert)
  assert(!regression('p95',a,[105,210]).alert)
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
