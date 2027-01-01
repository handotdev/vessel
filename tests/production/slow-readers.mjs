// Follow up a recovery result without changing the original burst or the
// release gate. The first 20 probes match the recovery drill. Keep the next
// 500 separate, and repeat with the same setup but no slow downloads.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { checkElapsed, stamp } from './clock.mjs'
import { paired } from './compare.mjs'
import { cookie, owner, prepare, replica, storage } from './lab.mjs'
import { meter, now, percentile, readerWindows, round } from './measure.mjs'
import { certificate, proxy } from './proxy.mjs'
import { cpu, stop } from './soak.mjs'

const {values}=parseArgs({options:{
  from:{type:'string'},output:{type:'string'},rounds:{type:'string'},engine:{type:'string'}
}})
const {from,output}=values
const rounds=Number(values.rounds??24)
assert.ok(from&&output&&!existsSync(output),'Pass --from and a new --output path')
assert.ok(Number.isSafeInteger(rounds)&&rounds>0&&rounds%4===0)
const engines=values.engine?[values.engine]:['blood','standalone']
for(const engine of engines)assert.ok(['blood','standalone'].includes(engine))

async function trial(lab,tls,sample,engine,name,downloads){
  const store=storage(lab.home)
  const front=await proxy(tls,lab.assets,{capacity:288})
  let server
  try{
    server=await replica(lab.builds[name],engine,store,front.origin,{metrics:'workers'})
    front.route(server)
    async function probes(count){
      const latency=[]
      for(let i=0;i<count;i++){
        const start=now()
        const r=await front.send('/health',{headers:{cookie:cookie(i%2)}})
        latency.push(round(now()-start))
        assert.equal(r.status,200)
        assert.deepEqual(JSON.parse(r.body),{member:{owner:owner(i%2),revision:0},instance:server.instance})
      }
      return latency
    }
    const start=stamp()
    const warm=await probes(20)
    const before=sample(server)
    const streams=Array.from({length:downloads},()=>front.start('/pulse?case=transfer').pause())
    await Promise.all(streams.map(async stream=>{
      const [headers]=await once(stream,'response')
      assert.equal(headers[':status'],200)
      assert.equal(headers['x-bless-engine'],engine)
      assert.equal(headers['x-trial-replica'],server.instance)
    }))
    const early=await probes(20)
    const later=await probes(500)
    await Promise.all(streams.map(async stream=>{
      assert.ok(!stream.readableEnded)
      let bytes=0
      for await(const chunk of stream){
        assert.ok(chunk.equals(Buffer.alloc(chunk.length,81)))
        bytes+=chunk.length
      }
      assert.equal(bytes,1024*1024)
    }))
    const end=stamp()
    const elapsedMs=round(end.at-start.at),wallMs=end.wall-start.wall
    checkElapsed(elapsedMs,wallMs)
    const after=sample(server)
    const expected=20+downloads+20+500
    const {stats}=front
    assert.equal(stats.requests,expected)
    assert.equal(stats.forwarded,expected)
    assert.equal(stats.completed,expected)
    for(const key of ['wrongEngine','failed','incomplete','posts'])assert.equal(stats[key],0)
    assert.deepEqual(stats.engines,{[server.instance]:expected})
    assert.deepEqual(stats.statuses,{200:expected})
    assert.deepEqual(stats.engines,stats.routed)
    assert.equal(front.inflight,0)
    front.route()
    const exit=await stop(server)
    const metrics=readerWindows(early,later)
    for(const [label,times] of Object.entries({warm,early,later})){
      for(const p of [50,95,99])metrics[label+'P'+p]=percentile(times,p)
    }
    // CPU covers the whole interval from after warmup to the last byte,
    // including any background transfers. Compare only like conditions.
    metrics.cpuMs=cpu(before,after)
    return {name,downloads,readinessRequests:1,metrics,warm,early,later,exit,stats,before,after,
      start:new Date(start.wall).toISOString(),elapsedMs,wallMs}
  }finally{
    await front.close()
    try{await server?.close()}finally{store.close()}
  }
}

const lab=prepare({from,variant:false})
try{
  const tls=certificate(lab.home)
  const {machine,sample}=meter(lab.home)
  const groups=engines.flatMap(engine=>[0,4].map(downloads=>({engine,downloads,pairs:[]})))
  for(let i=0;i<rounds;i++){
    const order=i%2?'BA':'AB'
    for(const group of i%4<2?groups:[...groups].reverse()){
      const {engine,downloads,pairs}=group
      const pair={order}
      for(const name of order)pair[name]=await trial(lab,tls,sample,engine,name,downloads)
      pairs.push(pair)
      console.log(i+1,order,engine,downloads,'early p95 ms',pair.A.metrics.earlyP95,pair.B.metrics.earlyP95,
        'later p95 ms',pair.A.metrics.laterP95,pair.B.metrics.laterP95)
    }
  }
  for(const group of groups){
    group.summary=paired(group.pairs)
    console.log(group.engine,group.downloads,JSON.stringify(group.summary))
  }
  writeFileSync(output,JSON.stringify({...lab.report,machine,rounds,groups,finished:new Date().toISOString()})+'\n',{flag:'wx'})
}finally{lab.cleanup()}
