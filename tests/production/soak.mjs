import assert from 'node:assert/strict'
import { checkTestSpace } from './space.mjs'
import { setTimeout as wait } from 'node:timers/promises'
import { replica, storage } from './lab.mjs'
import { now, paced, round, tailTimings, workerStats } from './measure.mjs'
import { proxy } from './proxy.mjs'
import { workload } from './workload.mjs'

function times(server) {
  return {startupMs:round(server.startupMs),readyMs:round(server.readyMs)}
}

export async function stop(server){
  const started=now()
  await server.close()
  const shutdownMs=round(now()-started)
  const metrics=workerStats(server)
  if(server.engine==='standalone'){
    assert.ok(metrics)
    for(const key of ['timeouts','faults','dbBusy','refused','errors'])assert.equal(metrics[key],0,key)
    for(const key of ['queued','active','bytes'])assert.equal(metrics.final[key],0,key)
  }
  return {...times(server),shutdownMs,metrics}
}

export function cpu(start,end){
  assert.deepEqual(start.pids,end.pids,'Unplanned process replacement')
  assert.ok(end.cpuMs>=start.cpuMs)
  return round(end.cpuMs-start.cpuMs)
}

// Withdraw B at the next scheduled native form, alternating the two
// stores. Observe the upstream request's finish before response headers.
// The traffic generator never pauses, injects a request or holds a reply.
export async function withdraw({monitor,front,stable,other,row,traffic}){
  const path=row.rotation%2?'/':'/account'
  const {promise,resolve,reject}=Promise.withResolvers()
  const timer=setTimeout(()=>reject(Error('Missed a pending native POST to '+path+' during rollback')),5000)
  let open=true
  monitor.post=(server,url,request,response)=>{
    if(server!==other||path!==url)return
    delete monitor.post
    const {instance}=server
    const post=front.stats.forwardedPosts,assignment=front.stats.routed[instance]
    request.once('finish',()=>{
      if(!open)return
      try{
        assert.equal(response(),undefined,'Retiring after the reply is too late')
        row.rollback=traffic([true,true])
        const begin=now()
        front.route(stable)
        row.pending=front.pending(other)
        assert.ok(row.pending>0)
        monitor.idle=retired=>{
          if(retired!==other)return
          row.drainMs=round(now()-begin)
          resolve({instance,path,post,assignment,reply:response()})
        }
      }catch(error){reject(error)}
    })
  }
  try{
    const {reply,...write}=await promise
    assert.equal(front.pending(other),0)
    assert.ok(reply?.complete,'Retired with an incomplete native POST')
    assert.equal(reply.statusCode,303)
    assert.equal(reply.headers.location,path)
    assert.equal(reply.headers['x-bless-engine'],other.engine)
    row.write={...write,status:reply.statusCode}
  }finally{
    open=false
    clearTimeout(timer)
    delete monitor.post
    delete monitor.idle
  }
}

export async function soak(lab,tls,{sample},{rate,seconds,engine,peer=engine,cycles,users,warm,limit,cooldown}){
  assert.ok(seconds>=cycles*6,'Need at least six seconds per cycle')
  checkTestSpace(lab.home,'soak setup')
  const store=storage(lab.home,users)
  const monitor={}
  const front=await proxy(tls,lab.assets,{monitor})
  const observations=[]
  let stable,other,transition,problem
  try {
    stable=await replica(lab.builds.A,engine,store,front.origin,{metrics:'workers'})
    front.route(stable)
    const work=await workload(lab,front,store,users,rate,limit)
    const offer=duration=>({rate,total:rate*duration,limit,send:work.next,reconcile:work.verify,inspect:work.inspect})
    const warmup=await paced({...offer(warm),tails:tailTimings()})
    const tails=tailTimings()
    const before=sample(stable)
    const instances=[stable.instance,'B-'+peer]
    const counts=()=>instances.map(key=>front.stats.routed[key]??0)
    let prior=counts(),rotatingCpu=0,rotation=0
    // Check actual upstream assignments in each of the four phases. Counting
    // at dispatch avoids attributing late replies to the next traffic split.
    function traffic(want){
      const current=counts()
      const delta=current.map((n,i)=>n-prior[i])
      assert.deepEqual(delta.map(Boolean),want,'Incorrect traffic split in cycle '+rotation)
      prior=current
      return delta
    }
    let row
    async function change(step){
      if(step===0){
        rotation++
        tails.mark(rotation,'starting')
        other=await replica(lab.builds.B,peer,store,front.origin,{metrics:'workers',generation:rotation})
        row={rotation,begin:sample(other)}
        tails.mark(rotation,'original')
      }else if(step===1){
        row.original=traffic([true,false])
        front.route(stable,other)
        tails.mark(rotation,'forward')
      }else if(step===2){
        row.forward=traffic([true,true])
        front.route(other)
        tails.mark(rotation,'upgraded')
      }else if(step===3){
        row.upgraded=traffic([false,true])
        front.route(other,stable)
        tails.mark(rotation,'rollback')
      }else if(step===4){
        await withdraw({monitor,front,stable,other,row,traffic})
        tails.mark(rotation,'stopping')
        row.end=sample(other)
        rotatingCpu+=cpu(row.begin,row.end)
        row.server=await stop(other)
        other=undefined
        row.stable=sample(stable)
        cpu(before,row.stable)
        observations.push(row)
        tails.mark(rotation,'original')
        if(rotation%10===0||rotation===cycles)console.log(new Date().toISOString(),'cycles',rotation,
          'requests',front.stats.requests,'RSS',row.stable.rssMiB,'MiB','FDs',row.stable.fds)
      }
    }
    const steps=[.04,.24,.42,.60,.76]
    let index=0
    function tick(n){
      if(problem)throw problem
      const cycle=Math.floor(index/steps.length)
      const step=index%steps.length
      if(cycle>=cycles||n<(cycle+steps[step])*rate*seconds/cycles)return
      assert.ok(!transition,'Missed a rollout deadline in cycle '+rotation)
      // Throw through paced() so it stops admission and reconciles in-flight saves.
      checkTestSpace(lab.home,'rotation '+(cycle+1)+', step '+(step+1))
      index++
      transition=change(step).catch(error=>{problem=error}).finally(()=>{transition=undefined})
    }
    const measured=await paced({...offer(seconds),tick,tails})
    await transition
    if(problem)throw problem
    assert.equal(observations.length,cycles)
    const tail=traffic([true,false])
    const after=sample(stable)
    assert.equal(front.inflight,0)
    front.route()
    const timedCpuMs=round(cpu(before,after)+rotatingCpu)
    const last=now()
    const checks=work.verify()
    assert.equal(checks.verified,measured.total+warmup.total)
    if(checks.verified>=16*users){
      assert.equal(checks.identities,users)
      assert.equal(checks.shopSessions,users)
    }
    // Measure retained resources with no HTTP traffic, after socket expiry.
    const remaining=cooldown*1000-(now()-last)
    if(remaining>0)await wait(remaining)
    const retained=sample(stable)
    const idleMs=round(now()-last)
    cpu(after,retained)
    const server=await stop(stable)
    const retainedRssDelta=round(retained.rssMiB-before.rssMiB)
    const retainedFdDelta=retained.fds-before.fds
    assert.ok(retainedFdDelta<=4,'Descriptors retained after cooldown: '+retainedFdDelta)
    return {engine,peer,cycles,users,warmup,measured,checks,readinessRequests:cycles+1,observations,
      tail,before,after,retained,idleMs,retainedRssDelta,retainedFdDelta,server,timedCpuMs,
      cpuUsPerRequest:round(1000*timedCpuMs/measured.total)}
  } finally {
    await transition
    await front.close()
    try{await Promise.all([stable?.close(),other?.close()])}finally{store.close()}
  }
}
