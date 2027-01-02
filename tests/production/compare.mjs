import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { replica, storage } from './lab.mjs'
import { median, paced, round, tailTimings } from './measure.mjs'
import { proxy } from './proxy.mjs'
import { cpu, stop } from './soak.mjs'
import { workload } from './workload.mjs'
import { publicReads } from './public.mjs'

export const pairedPlan=Object.freeze({rounds:16,seconds:16,rate:800,warm:4,users:640,idle:11,limit:64})

async function roundTrip(lab,tls,{sample},name,{engine,rate,seconds,warm,limit,users,mix,idle,probe,signedInterval,delivery}) {
  const store=storage(lab.home,users)
  const front=await proxy(tls,lab.assets)
  let server
  try {
    server=await replica(lab.builds[name],engine,store,front.origin,{metrics:'workers'})
    front.route(server)
    const fileProbe=probe==='files'
    let work
    if(probe&&!fileProbe){
      const {profiledAccount,profiledReads}=await import('./profile.mjs')
      work=probe==='account'?await profiledAccount(lab,front,store,users,rate*warm,rate,limit)
        :profiledReads(lab,front,server,users,probe,rate*warm,signedInterval)
    }else work=mix==='public'?publicReads(lab,front,server,users,{dynamic:delivery==='live'}):await workload(lab,front,store,users,rate,limit)
    const offer=duration=>({rate,total:rate*duration,limit,send:work.next,tails:tailTimings(),reconcile:work.verify,inspect:work.inspect})
    const observe=fileProbe?(await import('./profile.mjs')).observeFiles:undefined
    const warmup=await paced(offer(warm))
    // Reuse the three existing process samples for the descriptor breakdown.
    const split=engine==='blood'&&mix==='public'&&!!idle
    const before=sample(server,split)
    const warmConnections=idle&&front.connections()
    const timed=offer(seconds)
    const fileSamples=observe?.(timed.tails)
    const measured=await paced(timed)
    const after=sample(server,split)
    assert.equal(front.inflight,0)
    front.route()
    let retention
    if(idle){
      const connections=front.connections()
      await wait(idle*1000)
      const retained=sample(server,split)
      assert.deepEqual(before.pids,retained.pids)
      assert.deepEqual(front.connections(),{used:0,free:0})
      retention={warmConnections,connections,retained}
    }
    const exit=await stop(server)
    const checks=work.verify()
    assert.equal(checks.verified,measured.total+warmup.total)
    assert.deepEqual(Object.keys(checks.proxy.engines),[server.instance])
    const cpuUsPerRequest=round(1000*cpu(before,after)/measured.total)
    const {scheduled,service,delay,rps}=measured
    const metrics={cpuUsPerRequest,rps,msP50:scheduled.p50,msP95:scheduled.p95,msP99:scheduled.p99,
      serviceP50:service.p50,serviceP95:service.p95,serviceP99:service.p99,driverP99:delay.p99,
      rssMiB:after.rssMiB,fds:after.fds,startupMs:exit.startupMs,readyMs:exit.readyMs,shutdownMs:exit.shutdownMs}
    if(checks.opening){
      for(const p of [50,95,99])metrics['reserveP'+p]=checks.opening.scheduled['p'+p]
    }
    if(retention){
      metrics.idleFds=retention.retained.fds
      metrics.idleRssMiB=retention.retained.rssMiB
    }
    if(probe&&!fileProbe){
      for(const [mode,values] of Object.entries(checks.profile)){
        assert.equal(values.count,measured.byWork[mode].count)
        for(const field of ['p50','p95','p99']){
          metrics[mode+'/scheduled/'+field]=measured.byWork[mode][field]
          for(const kind of ['roundTrip','handler','outside']){
            assert.ok(values[kind][field]>0)
            metrics[mode+'/'+kind+'/'+field]=values[kind][field]
          }
        }
      }
    }
    return {name,warmup,measured,before,after,checks,exit,metrics,readinessRequests:1,retention,
      ...(fileProbe&&{fileSamples})}
  } finally {
    await front.close()
    try{await server?.close()}finally{store.close()}
  }
}

// A positive cost delta is worse except for throughput, which is paced.
// Preserve every raw pair so an inconclusive result can be investigated.
export function paired(pairs) {
  const summary={}
  for(const field of Object.keys(pairs[0].A.metrics)){
    const v=key=>pairs.map(pair=>pair[key].metrics[field])
    const a=v('A'),b=v('B')
    // Avoid turning exactly 5% into 5.000000000000004% at the gate.
    const ratios=a.map((value,i)=>Number((100*(b[i]-value)/value).toFixed(9)))
    const cost=ratios.map(n=>field==='rps'?-n:n)
    const worse=cost.filter(n=>n>5).length
    const deltaPct=round(median(ratios))
    const order=['AB','BA'].map(key=>median(cost.filter((_,i)=>pairs[i].order===key)))
    const investigate=median(cost)>5
    const consistent=investigate&&worse>=Math.ceil(0.75*cost.length)&&order.every(n=>n>5)
    summary[field]={previous:round(median(a)),candidate:round(median(b)),deltaPct,worse,
      costByOrder:order.map(round),investigate,consistent}
  }
  return summary
}

export async function compare(lab,tls,perf,config) {
  assert.equal(config.delivery,lab.report.live?'live':undefined)
  assert.equal(lab.builds.A.title,lab.builds.B.title)
  assert.notEqual(lab.report.builds.A.sdk,lab.report.builds.B.sdk)
  return measurePairs(lab,tls,perf,config)
}

// Isolate the outcome of one app choice. Both sides must use the exact
// same candidate. The ordinary comparison always needs two different SDKs.
export async function comparePrerender(lab,tls,perf,config){
  assert.equal(config.probe,'opt-in')
  assert.equal(config.mix,'public')
  assert.equal(lab.builds.A.title,lab.builds.B.title)
  const {A,B}=lab.report.builds
  for(const key of ['sdk','host','version','runtime','jsBytes','jsWire'])assert.deepEqual(A[key],B[key],key)
  assert.notEqual(A.executable,B.executable)
  const result=await measurePairs(lab,tls,perf,config)
  for(const pair of result.pairs){
    assert.equal(pair.A.checks.prerendered,0)
    const {prerendered,counts}=pair.B.checks
    assert.equal(prerendered,counts.publicHtml+counts.publicData)
    assert.ok(prerendered>0)
    if(config.signedInterval!==undefined){
      for(const side of [pair.A,pair.B]){
        const groups=side.checks.verified/config.signedInterval
        assert.equal(side.checks.identities,Math.min(groups,config.users))
        for(const phase of [side.warmup,side.measured]){
          const n=phase.total/config.signedInterval
          const expected=phase.total/2-n
          assert.deepEqual(Object.fromEntries(Object.entries(phase.byWork).map(([mode,t])=>[mode,t.count])),
            {publicHtml:expected,publicData:expected,privateHtml:n,privateData:n})
        }
      }
    }
  }
  return {...result,settings:{A:'live',B:'prerender'},qualifies:false}
}

// Compare two independent launches of the identical candidate. Keep the
// same request order, both labels and all live assertions. This deliberately
// has a different mode and cannot replace a release comparison.
export async function candidateControl(lab,tls,perf,config) {
  assert.equal(config.mode,'control')
  const candidate=lab.builds.B,info=lab.report.builds.B
  const builds={A:{...candidate,name:'A'},B:candidate}
  const report={...lab.report,builds:{A:info,B:info}}
  return measurePairs({...lab,builds,report},tls,perf,config)
}

async function measurePairs(lab,tls,perf,config) {
  // New files may incur one-time OS verification. Report the first start
  // separately and keep OS-warm process starts balanced on both sides.
  const initial={}
  for(const name of ['A','B']){
    const store=storage(lab.home)
    const front=await proxy(tls,lab.assets)
    try{
      const server=await replica(lab.builds[name],config.engine,store,front.origin,{metrics:'workers'})
      initial[name]={...await stop(server),readinessRequests:1}
    }finally{
      await front.close()
      store.close()
    }
  }
  const pairs=[]
  for(let n=0;n<config.rounds;n++){
    const order=n%2?'BA':'AB'
    const pair={order}
    for(const name of order){
      const result=await roundTrip(lab,tls,perf,name,config)
      console.log('pair',n+1,name,JSON.stringify(result.metrics))
      pair[name]=result
    }
    for(const field of ['counts','statuses','submitted','journal','shopEffects','identities','shopSessions','preparedSessions','firstSaves'])
      assert.deepEqual(pair.A.checks[field],pair.B.checks[field])
    pairs.push(pair)
  }
  return {initial,pairs,summary:paired(pairs)}
}
