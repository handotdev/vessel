// Hold a real committed form at the proxy until the next arrival would
// exceed the queue limit. The run must fail and still reconcile the store.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { prepare, replica, storage } from './lab.mjs'
import { certificate, proxy } from './proxy.mjs'
import { now, paced, tailTimings } from './measure.mjs'
import { workload } from './workload.mjs'

const {values:{from}}=parseArgs({options:{from:{type:'string'}}})
const lab=prepare({from,variant:false})
async function test(tls,name,engine,sameVisitor){
  // With two slots the same visitor's second request queues behind the
  // held acknowledgement. Its reply must survive both failure conditions.
  const users=sameVisitor?1:2,limit=sameVisitor?2:1,rate=8
  const store=storage(lab.home,users)
  const front=await proxy(tls,lab.assets)
  const latch=Promise.withResolvers()
  let server,timer
  const log=console.error,records={}
  try{
    server=await replica(lab.builds[name],engine,store,front.origin)
    front.route(server)
    const work=await workload(lab,front,store,users,rate,limit)
    let secondVisit
    function send(n){
      if(n===1)secondVisit=now()
      return work.next()
    }
    const acknowledged=front.beforeFormAck(async(writer,headers,status)=>{
      assert.equal(writer,server)
      assert.equal(status,303)
      await latch.promise
      if(sameVisitor&&secondVisit)await wait(Math.max(0,secondVisit+2050-now()))
    })
    acknowledged.catch(()=>{})
    timer=setTimeout(()=>latch.resolve(),6000)
    // Recorded timings and counts must survive the expected rejection.
    console.error=(label,line,...rest)=>{
      if(['Stopped arrivals','Partial durations','Reconciled partial workload'].includes(label))records[label]=JSON.parse(line)
      else log(label,line,...rest)
    }
    await assert.rejects(paced({rate,total:32,limit,send,tails:tailTimings(),reconcile:work.verify,inspect:work.inspect,
      tick(n){if(n>limit+rate*2)latch.resolve()}}),/Backlog exceeded two seconds/)
    console.error=log
    await acknowledged
    const stopped=records['Stopped arrivals'],timing=records['Partial durations']
    assert.equal(stopped.issued,limit)
    assert.equal(stopped.completed,limit)
    assert.equal(stopped.unverified,0)
    assert.equal(stopped.overdueVisits,sameVisitor?1:0)
    assert.equal(stopped.reconciliation,'verified')
    assert.ok(stopped.queuePeak>rate*2)
    assert.equal(stopped.peak,limit)
    assert.deepEqual(stopped.statuses,sameVisitor?{303:1,200:1}:{303:1})
    assert.equal(timing.scheduled.count,limit)
    assert.equal(timing.sessionWait.count,sameVisitor?1:0)
    if(sameVisitor){
      assert.ok(timing.sessionWait.maxMs>2000)
      assert.equal(timing.tails.longest.delay.mode,'accountData')
    }
    const first=timing.tails.longest.service
    assert.equal(first.mode,'shopForm')
    assert.equal(first.instance,server.instance)
    assert.ok(first.service>=1900)
    assert.equal(timing.tails.slow.shopForm.count,1)
    assert.ok(first.handler>=0&&first.handler<first.service)
    const checks=work.verify()
    assert.equal(checks.verified,limit)
    assert.equal(checks.shopEffects,1)
    assert.deepEqual(records['Reconciled partial workload'],{
      verified:limit,setup:users,proxy:3,submitted:1,forwarded:1,executions:1,shopEffects:1,journal:0,invalid:0
    },'Missing independent accounting after the rejected batch')
    console.log(server.instance,JSON.stringify(records))
  }finally{
    console.error=log
    clearTimeout(timer)
    latch.resolve()
    await front.close()
    try{await server?.close()}finally{store.close()}
  }
}

try{
  const tls=certificate(lab.home)
  for(const engine of ['blood','standalone']){
    for(const name of from?['A','B']:['B']){
      await test(tls,name,engine,false)
      await test(tls,name,engine,true)
    }
  }
}finally{lab.cleanup()}
