// Review the 20 reads next to stalled transfers separately from the burst
// and the 32 recovery reads. No reported percentile stands in for samples.
import assert from 'node:assert/strict'
import { engines, verifyShortInterval } from './audit.mjs'
import { paired } from './compare.mjs'
import { percentile, round } from './measure.mjs'

export const recoveryRounds=32

function distribution(batch,values,total){
  assert.equal(values.length,total,'Incomplete timing batch')
  assert.ok(values.every(ms=>Number.isFinite(ms)&&ms>0),'Invalid timing sample')
  for(const p of [50,95,99])assert.equal(batch['p'+p],percentile(values,p),'Wrong p'+p)
}

export function checkRecoveryRound(report,engine){
  const results={}
  assert.equal(report.cases.length,4)
  for(const name of ['A','B']){
    const row=report.cases.find(r=>r.engine===engine&&r.name===name)
    assert.equal(row.readinessRequests,1)
    assert.equal(row.slowBytes,4*1024*1024)
    assert.ok(row.readyMs>0&&row.shutdownMs>0&&row.recoveryMs>0)
    assert.deepEqual(row.before.pids,row.after.pids)
    assert.deepEqual(row.before.pids,row.retained.pids)
    verifyShortInterval(row,row.elapsedMs,row.wallMs)
    assert.ok(Number.isFinite(row.idleMs)&&row.idleMs>=11000)
    assert.ok(row.trafficMs+row.recoveryMs+row.idleMs+row.shutdownMs<=row.elapsedMs)
    assert.ok(row.status[200]>0&&row.status[200]<=256)
    assert.ok(Object.keys(row.status).every(status=>['200','502','503'].includes(status)))
    assert.deepEqual(row.alert.map(a=>[a.phase,a.firing]),[['overload',true],['recovery',false]])
    assert.deepEqual(row.alert.map(a=>[a.samples,a.failures]),[[288,288-row.status[200]],[32,0]])
    assert.ok(Date.parse(row.alert[1].at)>=Date.parse(row.alert[0].at))
    for(const [batch,n] of [[row.warmup,20],[row.concurrent,20],[row.healthy,32]]){
      distribution(batch,batch.latency,n)
      assert.equal(batch.statuses.length,n)
      assert.ok(batch.statuses.every(status=>status===200))
    }
    distribution(row.overload,row.burst.map(s=>s.ms),288)
    const status={}
    for(const sample of row.burst){
      assert.ok([200,502,503].includes(sample.status))
      status[sample.status]=(status[sample.status]??0)+1
    }
    assert.deepEqual(status,row.status)
    assert.ok(Number.isSafeInteger(row.protectedRejects)&&row.protectedRejects>=0&&row.protectedRejects<=row.status[503])
    assert.equal(row.overload.rps,round(288000/row.trafficMs))
    assert.equal(row.overload.cpuUsPerRequest,round(1000*(row.recovered.cpuMs-row.atCapacity.cpuMs)/288))
    const snapshots=[row.before,row.atCapacity,row.peak,row.recovered,row.after,row.retained]
    for(const [i,sample] of snapshots.entries()){
      assert.deepEqual(sample.pids,row.before.pids)
      assert.ok(sample.rssMiB>0&&sample.fds>0&&Number.isFinite(sample.cpuMs))
      if(i)assert.ok(sample.cpuMs>=snapshots[i-1].cpuMs)
    }
    assert.ok(Math.max(...row.burst.map(r=>r.ms))<=row.trafficMs+.001)
    assert.ok(row.healthy.latency.reduce((n,ms)=>n+ms,0)<=row.recoveryMs+.02)
    assert.equal(row.proxy.wrongEngine,0)
    assert.equal(row.proxy.incomplete,0)
    for(const key of ['requests','completed','forwarded'])assert.equal(row.proxy[key],364)
    assert.deepEqual(row.proxy.routed,{[name+'-'+engine]:364})
    assert.deepEqual(row.proxy.engines,{[name+'-'+engine]:364-row.proxy.failed})
    assert.deepEqual(row.proxy.statuses,{...row.status,200:row.status[200]+76})
    assert.equal(row.proxy.failed,row.status[502]??0)
    assert.ok(row.retained.fds<=row.before.fds+3)
    assert.equal(Object.values(row.status).reduce((n,x)=>n+x,0),288)
    assert.ok(row.status[503]>0)
    if(name==='B'){
      assert.equal(row.proxy.failed,0,'The candidate must respond explicitly to overload')
      assert.equal(row.protectedRejects,row.status[503])
    }
    if(engine==='standalone'){
      for(const k of ['faults','timeouts','dbBusy','errors'])assert.equal(row.workers[k],0,k)
      for(const k of ['active','queued','bytes'])assert.equal(row.workers.final[k],0,k)
    }
    results[name]={burst:row.status,protectedRejects:row.protectedRejects,recovery32Ms:row.recoveryMs,
      verified:row.proxy.completed,probes:row.readinessRequests,slowBytes:row.slowBytes,
      fds:[row.before.fds,row.peak.fds,row.retained.fds],rssMiB:[row.before.rssMiB,row.peak.rssMiB,row.retained.rssMiB],
      overload:row.overload,alert:row.alert.map(a=>a.firing)}
  }
  return results
}

export function checkRecovery(report,engine){
  assert.ok(engines.includes(engine))
  const {rounds,cases}=report
  assert.ok(Number.isSafeInteger(rounds)&&rounds>=recoveryRounds&&rounds%4===0)
  assert.equal(cases.length,rounds*4)
  const samples=[],pairs=[]
  for(let i=0;i<rounds;i++){
    const rows=cases.slice(i*4,i*4+4)
    const order=i%2?'BA':'AB'
    const kinds=i%4<2?engines:[...engines].reverse()
    assert.deepEqual(rows.map(r=>r.name+'-'+r.engine),kinds.flatMap(key=>[...order].map(name=>name+'-'+key)))
    samples.push(checkRecoveryRound({cases:rows},engine))
    const pair={order}
    for(const row of rows.filter(r=>r.engine===engine)){
      const metrics={...row.overload,recovery32Ms:row.recoveryMs,recoveryP50:row.healthy.p50,
        recoveryP95:row.healthy.p95,recoveryP99:row.healthy.p99,
        concurrentP50:row.concurrent.p50,concurrentP95:row.concurrent.p95,concurrentP99:row.concurrent.p99,
        readyMs:row.readyMs,shutdownMs:row.shutdownMs,idleFds:row.retained.fds,idleRssMiB:row.retained.rssMiB}
      assert.ok(Object.values(metrics).every(n=>Number.isFinite(n)&&n>0))
      pair[row.name]={metrics}
    }
    pairs.push(pair)
  }
  return {rounds,samples,summary:paired(pairs)}
}
