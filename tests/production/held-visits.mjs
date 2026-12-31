// Force the schedule to visit one shopper twice while a save is awaiting
// acknowledgement. The other shopper's reads and writes must continue.
import assert from 'node:assert/strict'
import { replica, storage } from './lab.mjs'
import { proxy } from './proxy.mjs'
import { paced } from './measure.mjs'
import { workload } from './workload.mjs'

export async function heldVisits(lab,tls,engine){
  const store=storage(lab.home,2)
  const front=await proxy(tls,lab.assets)
  const hold=Promise.withResolvers()
  let server,timer
  try{
    server=await replica(lab.builds.B,engine,store,front.origin)
    front.route(server)
    const work=await workload(lab,front,store,2,12,6)
    const finished=[]
    let held=false
    const ack=front.beforeFormAck(async(writer,headers,status)=>{
      assert.equal(writer,server)
      assert.equal(status,303)
      held=true
      await hold.promise
    })
    ack.catch(()=>{})
    // The timeout is a failure path. Only the fifth scheduled visit can
    // prove that the two later visits to the same shelf were outstanding.
    timer=setTimeout(()=>hold.resolve(),5000)
    const timing=await paced({rate:12,total:6,limit:6,async send(n){
      try{
        if(n===4){
          assert.ok(held)
          assert.ok(!finished.includes(0))
        }
        const reply=work.next()
        if(n===4)hold.resolve()
        const result=await reply
        finished.push(n)
        return result
      }catch(error){hold.resolve();throw error}
    }})
    await ack
    const checks=work.verify()
    assert.equal(checks.verified,6)
    assert.equal(checks.proxy.requests,8)
    assert.deepEqual(finished.filter(n=>n%2===0),[0,2,4])
    assert.ok(finished.indexOf(1)<finished.indexOf(0),'An unrelated shopper stalled')
    assert.equal(checks.submitted,2)
    assert.equal(checks.journal,1)
    assert.equal(checks.shopEffects,1)
    assert.equal(timing.sessionWait.count,2)
    assert.ok(timing.sessionWait.maxMs>0)
    assert.ok(timing.delay.max>=timing.sessionWait.maxMs)
    return {engine,readinessRequests:1,finished,checks,timing}
  }finally{
    clearTimeout(timer)
    hold.resolve()
    await front.close()
    try{await server?.close()}finally{store.close()}
  }
}
