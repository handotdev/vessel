// Intentional overload is kept separate from within-capacity measurements.
// The only target is the just-launched replica on a private loopback port.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { setImmediate as turn, setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { cookie, owner, prepare, replica, storage } from './lab.mjs'
import { meter, now, percentile, round, workerStats } from './measure.mjs'
import { certificate, proxy } from './proxy.mjs'
import { shortInterval, stamp } from './clock.mjs'

const capacity=288
const {values}=parseArgs({options:{from:{type:'string'},output:{type:'string'},engine:{type:'string'},rounds:{type:'string'}}})
const rounds=Number(values.rounds??1)
assert.ok(Number.isSafeInteger(rounds)&&rounds>=1)
if(rounds>1)assert.ok(values.from&&rounds%4===0,'Balance the engine and release order in multiples of four rounds')
const label=()=>new Date().toISOString()

// A small, local alert rule. Evaluate completed batches of client
// observations. Five 5xx responses trip it. Only a clean window clears it.
function monitor(){
  const transitions=[]
  let firing=false
  return {transitions,observe(phase,statuses){
    const failures=statuses.filter(s=>s>=500).length
    if((!firing&&failures>=5)||(firing&&failures===0&&statuses.length>=20)){
      firing=!firing
      transitions.push({phase,at:label(),firing,samples:statuses.length,failures})
    }
  }}
}

function percentiles(latency){
  return {p50:percentile(latency,50),p95:percentile(latency,95),p99:percentile(latency,99)}
}

async function test(lab,tls,sample,engine,name){
  const store=storage(lab.home)
  const front=await proxy(tls,lab.assets,{capacity})
  const server=await replica(lab.builds[name],engine,store,front.origin,{metrics:'workers'})
  const alert=monitor()
  const probes=async count=>{
    const statuses=[],latency=[]
    for(let i=0;i<count;i++){
      const start=now()
      const r=await front.send('/health',{headers:{cookie:cookie(i%2)}})
      latency.push(round(now()-start))
      assert.equal(r.status,200)
      assert.deepEqual(JSON.parse(r.body),{member:{owner:owner(i%2),revision:0},instance:server.instance})
      statuses.push(r.status)
    }
    return {statuses,latency,...percentiles(latency)}
  }
  try{
    const start=stamp()
    front.route(server)
    const warmup=await probes(20)
    alert.observe('warmup',warmup.statuses)
    const before=sample(server)
    // Pause four HTTP/2 streams beyond the initial flow-control window.
    // A separate identity must still be readable during that backpressure.
    const slow=Array.from({length:4},()=>front.start('/pulse?case=transfer').pause())
    await Promise.all(slow.map(async stream=>{
      const [head]=await once(stream,'response')
      assert.equal(head[':status'],200)
      assert.equal(head['x-bless-engine'],engine)
      assert.equal(head['x-trial-replica'],server.instance)
    }))
    const concurrent=await probes(20)
    await Promise.all(slow.map(async stream=>{
      assert.ok(!stream.readableEnded)
      let bytes=0
      for await(const chunk of stream){
        assert.ok(chunk.equals(Buffer.alloc(chunk.length,81)))
        bytes+=chunk.length
      }
      assert.equal(bytes,1024*1024)
    }))
    const atCapacity=sample(server)
    const burst=now(),requests=[],status={},metadata=[],latency=[],samples=[]
    for(let n=0;n<capacity;n++){
      // Let the TLS peer consume frames between batches without sequencing
      // requests on the previous completions.
      if(n%16===0)await turn()
      const issued=now()
      requests.push(front.send('/pulse?case=busy').then(response=>{
        const ms=round(now()-issued)
        latency.push(ms)
        samples.push({ms,status:response.status})
        return response
      }))
    }
    const peak=sample(server)
    const replies=await Promise.all(requests)
    const trafficMs=round(now()-burst)
    const recovered=sample(server)
    assert.deepEqual(atCapacity.pids,recovered.pids)
    const overload={...percentiles(latency),rps:round(1000*capacity/trafficMs),
      cpuUsPerRequest:round(1000*(recovered.cpuMs-atCapacity.cpuMs)/capacity)}
    for(const r of replies){
      status[r.status]=(status[r.status]??0)+1
      assert.equal(r.instance,server.instance)
      if(r.status===200)assert.equal(r.body,'complete')
      else {
        assert.ok([502,503].includes(r.status),'Unexpected overload response '+r.status)
        assert.ok(!r.body.includes('complete'))
        if(r.status===503)metadata.push(r.headers)
      }
    }
    alert.observe('overload',replies.map(row=>row.status))
    const recovery=now()
    const healthy=await probes(32)
    const recoveryMs=round(now()-recovery)
    alert.observe('recovery',healthy.statuses)
    const after=sample(server)
    const protectedRejects=metadata.filter(h=>h['retry-after']==='1'&&h['cache-control']==='no-store').length
    console.log('Burst',name,engine,JSON.stringify({status,protectedRejects,recoveryMs,proxy:front.stats}))
    assert.ok(status[200]>0 && status[200]<=256)
    assert.equal(front.stats.failed,status[502]??0)
    assert.equal(front.stats.requests,20+4+20+capacity+32)
    assert.equal(front.stats.forwarded,front.stats.requests)
    assert.equal(front.stats.wrongEngine,0)
    assert.equal(front.inflight,0)
    assert.deepEqual(alert.transitions.map(t=>[t.phase,t.firing]),[['overload',true],['recovery',false]])
    if(name==='B'){
      assert.equal(front.stats.failed,0,'Every overloaded request must receive an explicit response')
      assert.ok(metadata.length>0,'Saw no explicit overload indication')
      assert.equal(protectedRejects,metadata.length,'503 must be uncacheable and advise when to try a safe read')
    }
    front.route()
    // Proxy reaps idle connections after 4 s. Sample after the longest
    // listener idle deadline before checking retained descriptors.
    const idle=now()
    let remaining=11000
    do{
      await wait(Math.ceil(remaining))
      remaining=11000-(now()-idle)
    }while(remaining>0)
    const idleMs=round(now()-idle)
    const retained=sample(server)
    assert.deepEqual(retained.pids,before.pids)
    assert.ok(retained.fds<=before.fds+3,'Possible descriptor leak')
    const shutdown=now()
    await server.close()
    const shutdownMs=round(now()-shutdown)
    const workers=workerStats(server)
    if(engine==='standalone'){
      assert.equal(workers.timeouts,0)
      assert.equal(workers.faults,0)
      assert.equal(workers.final.queued,0)
      assert.equal(workers.final.active,0)
      assert.equal(workers.final.bytes,0)
    }
    const timing=shortInterval(start,stamp(),{engine,name,requests:front.stats.requests,status,idleMs,shutdownMs})
    return {engine,name,readinessRequests:1,...timing,idleMs,
      readyMs:round(server.readyMs),warmup,slowBytes:slow.length*1024*1024,concurrent,
      trafficMs,overload,status,protectedRejects,healthy,recoveryMs,alert:alert.transitions,shutdownMs,proxy:front.stats,
      before,atCapacity,peak,recovered,after,retained,burst:samples,workers}
  } finally {
    await front.close()
    try{await server.close()}finally{store.close()}
  }
}

const names=values.from?['A','B']:['B']
const engines=values.engine?[values.engine]:['blood','standalone']
const lab=prepare({from:values.from,variant:false,names})
try{
  const tls=certificate(lab.home)
  const {machine,sample}=meter(lab.home)
  const cases=[]
  for(let i=0;i<rounds;i++){
    const order=i%2?[...names].reverse():names
    const kinds=i%4<2?engines:[...engines].reverse()
    console.log('Recovery round',i+1,order.join(''),kinds.join(','))
    for(const engine of kinds)for(const name of order)cases.push(await test(lab,tls,sample,engine,name))
  }
  if(values.output)writeFileSync(values.output,JSON.stringify({...lab.report,machine,rounds,cases},null,2)+'\n',{flag:'wx'})
  console.log('Verified slow consumers, overload, local alert transitions, recovery and resource retention')
} finally {lab.cleanup()}
