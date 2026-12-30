import test from 'node:test'
import assert from 'node:assert/strict'
import {reviewMemory} from './production/storefront/retention.mjs'

function sample(engine='blood',clients=48) {
  const builds={},runs=[]
  let t=1000,pid=1
  for(const order of ['AB','BA','BA','AB'])for(const version of order){
    const flags=engine==='blood'?['build']:['build','--standalone','--offline']
    if(version==='B'&&engine==='standalone')flags.push('--no-prerender')
    builds[version]={engine,version,sdk:version,source:'fixture',flags,build:version,
      routes:{},host:'host'+version,binary:'binary'+version}
    const pids=engine==='standalone'?[pid++]:[pid++,pid++]
    const point=(kind,fields)=>({kind,...fields,pids:[...pids],fds:25,cpuMs:t/10,
      rssMiB:version==='A'?100:105,wall:t+5000,at:t,span:0.1})
    t+=1000
    const samples=[point('ready')]
    for(let i=0;i<6;i++){
      const n=!i?clients*200:clients===1?24000:76800
      t+=5000
      samples.push(point(i?'read':'warm',{requests:n,totals:[5,2,1,1,1].map(k=>k*n/10),slow:1}))
    }
    const end=t
    for(const delay of [250,2000,6000,12000,16000]){
      t=end+delay
      samples.push(point('idle',{delay}))
    }
    runs.push({version,order,samples})
  }
  return {engine,clients,builds,runs,position:'layout'}
}

test('memory comparisons keep counts fixed and check both orders before rounding',()=>{
  for(const engine of ['blood','standalone'])for(const n of [1,12,48]){
    const report=sample(engine,n)
    const verified=()=>reviewMemory(report,report.builds)
    const clean=verified()
    assert.equal(clean.reads,n===1?960000:3072000)
    assert.equal(clean.warm,n*200*8)
    assert.equal(clean.slow,48)
    assert.deepEqual(clean.alerts,[])
    for(const r of report.runs)if(r.version==='B'&&r.order==='AB')r.samples.at(-1).rssMiB=118
    assert.deepEqual(verified().alerts,[])
    for(const r of report.runs)if(r.version==='B'){
      r.samples.at(-1).rssMiB=105.0001
      r.samples[6].fds=27
    }
    assert.deepEqual(verified().alerts,['loaded/fds','settled/rssMiB'])
  }
})

test('one outlying baseline cannot conceal a repeatable retained memory increase',()=>{
  const report=sample()
  const values=[140,120,120,100,120,100,100,120]
  for(const [i,run] of report.runs.entries())run.samples.at(-1).rssMiB=values[i]
  const result=reviewMemory(report,report.builds)
  const rss=result.stats.settled.rssMiB
  assert.equal(rss.paired,20)
  assert.deepEqual(rss.stats.changes,[0,20])
  assert.deepEqual(result.alerts,['settled/rssMiB'])
  assert.equal(rss.overBudget,3)
  assert.equal(rss.bothOrders,false)
})

test('rejects different work, a changed app, lost processes and shortened idle readings',()=>{
  const fixture=sample('standalone')
  for(const mutate of [
    r=>r.clients=12,r=>r.position='none',r=>r.runs.pop(),r=>r.runs[0].order='BA',
    r=>r.runs[0].version='B',r=>r.runs[0].samples.pop(),
    r=>r.builds.A.sdk='other',r=>r.builds.B.binary='another',r=>r.builds.B.host='wrong',
    r=>r.builds.A.source='elsewhere',r=>r.builds.A.routes={hidden:[]}
  ]){
    const bad=structuredClone(fixture)
    mutate(bad)
    assert.throws(()=>reviewMemory(bad,fixture.builds))
  }
  for(const mutate of [
    s=>s[0].fds=0,s=>s[2].pids.pop(),s=>s[3].rssMiB=Infinity,
    s=>s[1].requests--,s=>s[2].totals.reverse(),s=>s[3].slow=-1,
    s=>s[2].wall+=200,s=>s[4].span=3,s=>s[4].at=s[3].at,
    s=>s.at(-1).delay=1000,s=>{s.at(-1).wall-=3000;s.at(-1).at-=3000},
    s=>s[7].requests=8,s=>s[0].kind='read'
  ]){
    const bad=structuredClone(fixture)
    mutate(bad.runs[1].samples)
    assert.throws(()=>reviewMemory(bad,fixture.builds))
  }
})
