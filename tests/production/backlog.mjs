// Hold a real committed form at the proxy until the next arrival would
// exceed the queue limit. The run must fail and still reconcile the store.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { prepare, replica, storage } from './lab.mjs'
import { certificate, proxy } from './proxy.mjs'
import { now, paced, tailTimings } from './measure.mjs'
import { workload } from './workload.mjs'

const {values:{from}}=parseArgs({options:{from:{type:'string'}}})
const lab=prepare({from,variant:false,expireAttempt:19})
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
      if(['Stopped arrivals','Occupied slots','Partial durations','Reconciled partial workload'].includes(label))records[label]=JSON.parse(line)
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
    const slots=records['Occupied slots']
    assert.equal(slots.active,limit)
    assert.equal(slots.waiting,stopped.queuePeak)
    assert.equal(slots.omitted,0)
    assert.deepEqual(slots.rows.map(r=>r.index),sameVisitor?[0,1]:[0])
    assert.ok(slots.rows.every(r=>r.verified&&r.instance===server.instance&&r.ageMs>=0&&r.settledMs>=0))
    const held=slots.rows[0]
    assert.equal(held.mode,'shopForm')
    assert.equal(held.status,303)
    assert.ok(held.ageMs>=1900)
    assert.equal(held.resumedMs,undefined)
    assert.equal(held.handler,timing.tails.longest.service.handler)
    assert.deepEqual(stopped.statuses,sameVisitor?{303:1,200:1}:{303:1})
    assert.equal(timing.scheduled.count,limit)
    assert.equal(timing.sessionWait.count,sameVisitor?1:0)
    if(sameVisitor){
      assert.equal(slots.rows[1].mode,'accountData')
      assert.equal(slots.rows[1].status,200)
      assert.ok(slots.rows[1].resumedMs>=0)
      assert.ok(slots.rows[1].resumedMs<=slots.rows[1].settledMs)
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

// Let the real server commit and acknowledge one save. Alter only the
// driver's closing wall-clock sample, never the host or the server clock.
async function testClock(tls,name,engine){
  const store=storage(lab.home,1)
  const front=await proxy(tls,lab.assets)
  const wall=Date.now,log=console.error,records={}
  let server
  try{
    server=await replica(lab.builds[name],engine,store,front.origin)
    front.route(server)
    const work=await workload(lab,front,store,1,8,1)
    try{
      console.error=(label,line,...rest)=>{
        if(['Stopped arrivals','Occupied slots','Partial durations','Reconciled partial workload'].includes(label))records[label]=JSON.parse(line)
        else log(label,line,...rest)
      }
      await assert.rejects(paced({rate:8,total:1,limit:1,tails:tailTimings(),reconcile:work.verify,inspect:work.inspect,
        async send(){
          const result=await work.next()
          assert.equal(result.status,303)
          Date.now=()=>wall()+250
          return result
        }
      }),/Wall and monotonic clock disagree/)
    }finally{
      Date.now=wall
      console.error=log
    }
    assert.equal(work.verify().shopEffects,1)
    assert.equal(records['Occupied slots'],undefined)
    assert.deepEqual(records['Reconciled partial workload'],{
      verified:1,setup:1,proxy:2,submitted:1,forwarded:1,executions:1,shopEffects:1,journal:0,invalid:0
    },'Missing independent accounting after the closing clock rejection')
    const stopped=records['Stopped arrivals']
    assert.equal(stopped.previousDue,undefined)
    assert.equal(stopped.reconciliation,'verified')
    assert.deepEqual(stopped.statuses,{303:1})
    const timing=records['Partial durations']
    assert.equal(timing.scheduled.count,1)
    assert.equal(timing.tails.longest.service.instance,server.instance)
    console.log(server.instance,'rejected clock',JSON.stringify(records))
  }finally{
    await front.close()
    try{await server?.close()}finally{store.close()}
  }
}

// Fail on either side of the durable attempt. Keep the rejection and
// check every earlier acknowledgement independently.
async function testRefusal(tls,name,engine,attempted){
  const store=storage(lab.home,1)
  const front=await proxy(tls,lab.assets)
  const log=console.error
  let server,stop,observed
  try{
    server=await replica(lab.builds[name],engine,store,front.origin)
    front.route(server)
    const work=await workload(lab,front,store,1,160,1)
    // Save then remove one record, advance the account twice and submit
    // one invalid form. An empty shelf alone would hide both changes.
    for(let i=0;i<19;i++)await work.next()
    const before=work.verify()
    assert.deepEqual([before.submitted,before.journal,before.shopEffects],[5,2,2])
    if(!attempted)store.db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON attempts
      WHEN new.operation='intent-19' BEGIN SELECT RAISE(ABORT,'private-trigger-text'); END;`)
    console.error=(tag,line,...rest)=>{
      if(tag==='Unverified workload')observed=JSON.parse(line)
      else if(tag==='Stopped arrivals')stop=JSON.parse(line)
      else log(tag,line,...rest)
    }
    await assert.rejects(paced({rate:20,total:1,limit:1,send:work.next,reconcile:work.verify,inspect:work.inspect}),
      attempted?/Unexpected 503 on nativeForm/:/Unexpected 500 on nativeForm/)
    console.error=log
    assert.equal(stop.unverified,1)
    assert.equal(stop.reconciliation,undefined)
    assert.throws(work.verify)
    assert.deepEqual([observed.verified,observed.submitted,observed.forwarded,observed.executions],[19,6,6,6])
    assert.equal(observed.rows.length,1)
    const [row]=observed.rows
    assert.equal(row.instance,server.instance)
    assert.deepEqual([row.index,row.executions,row.denied,row.commits,row.current,row.expectedBefore],[19,1,0,0,2,2])
    if(attempted){
      assert.deepEqual([row.status,row.retry,row.attempts],[503,1,1])
      assert.deepEqual(row.failure,{stage:'admit',sqlite:0})
      assert.deepEqual(observed.effectCheck,{status:'matched',shopEffects:2,journal:2,withoutAttempt:0,afterAttempt:1})
    }else{
      assert.deepEqual([row.status,row.attempts],[500,0])
      assert.equal(row.failure?.stage,'attempt')
      assert.deepEqual(observed.effectCheck,{status:'matched',shopEffects:2,journal:2,withoutAttempt:1})
    }
    // Change earlier evidence without altering the refused row or totals.
    // Roll back each edit and make sure we check fresh state every time.
    function corrupt(db,sql){
      db.exec('BEGIN IMMEDIATE')
      try{
        db.exec(sql)
        const {rows,journal,shopEffects,effectCheck}=work.inspect()
        assert.deepEqual(rows,[row])
        assert.deepEqual([journal,shopEffects],[2,2])
        assert.deepEqual(effectCheck,{status:'failed'})
        return {journal,effectCheck}
      }finally{
        db.exec('ROLLBACK')
        assert.deepEqual(work.inspect().effectCheck,observed.effectCheck)
      }
    }
    const corruption=corrupt(store.db,"UPDATE executions SET operation=NULL WHERE operation='intent-3'")
    corrupt(store.db,"UPDATE attempts SET expected=0 WHERE operation='intent-8'")
    if(attempted){
      corrupt(store.db,"UPDATE attempts SET expected=1 WHERE operation='intent-19'")
      corrupt(store.db,"UPDATE attempts SET owner='private-other' WHERE operation='intent-19'")
    }
    // Swap the two previous operations consistently across both tables.
    corrupt(store.db,`UPDATE journal SET operation='temp' WHERE operation='intent-3';
      UPDATE journal SET operation='intent-3' WHERE operation='intent-8';
      UPDATE journal SET operation='intent-8' WHERE operation='temp';
      UPDATE attempts SET operation=CASE operation WHEN 'intent-3' THEN 'intent-8' ELSE 'intent-3' END
        WHERE operation IN ('intent-3','intent-8')`)
    const shop=new DatabaseSync(store.shop)
    try{
      // Inspection opens its own reader, so commit this edit first.
      shop.exec('UPDATE changes SET saved=0 WHERE saved=1')
      const damaged=work.inspect()
      assert.deepEqual(damaged.rows,[row])
      assert.equal(damaged.shopEffects,2)
      assert.deepEqual(damaged.effectCheck,{status:'failed'})
    }finally{shop.close()}
    assert.throws(work.verify)
    const result={stop,observed,corruption}
    assert.doesNotMatch(JSON.stringify(result),/private|runout|[a-f0-9]{48}|intent-|after-rain|SQLITE|\.sqlite/)
    console.log(server.instance,'rejected attempt',JSON.stringify(result))
  }finally{
    console.error=log
    try{await front.close()}finally{try{await server?.close()}finally{store.close()}}
  }
}

try{
  const tls=certificate(lab.home)
  for(const engine of ['blood','standalone']){
    for(const name of from?['A','B']:['B']){
      await testRefusal(tls,name,engine,false)
      await testRefusal(tls,name,engine,true)
      await testClock(tls,name,engine)
      await test(tls,name,engine,false)
      await test(tls,name,engine,true)
    }
  }
}finally{lab.cleanup()}
