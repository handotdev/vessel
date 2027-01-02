import assert from 'node:assert/strict'
import { test } from 'node:test'
import { paced } from './production/measure.mjs'

function capture(t) {
  const lines=new Map()
  t.mock.method(console,'error',(name,v)=>lines.set(name,v))
  return name=>{
    assert.ok(lines.has(name),'Expected '+name)
    return JSON.parse(lines.get(name))
  }
}

test('a backlog identifies the 64 occupied slots independently of completion order',async t=>{
  const read=capture(t)
  const latch=Promise.withResolvers()
  // Nine interleaved files can finish while the oldest form is still open.
  const file=index=>index%16===7||index%16===13
  const limit=64,rate=320,issued=limit+9,stop=issued+2*rate
  const indices=[]
  let checks=0
  const timeout=setTimeout(latch.resolve,8000)
  t.after(()=>clearTimeout(timeout))
  await assert.rejects(paced({rate,total:stop+rate,limit,
    tick(n){if(n>stop)latch.resolve()},
    async send(index){
      indices.push(index)
      if(file(index))return {status:200,mode:index%16===7?'browserAsset':'publicFile',instance:'A-blood'}
      await latch.promise
      if(index===0){
        await new Promise(done=>setImmediate(done))
        return {status:422,mode:'invalidForm',instance:'B-blood',
          timing:'handler;dur=2188, ingress;dur=0.09, private-value;dur=42',body:'private-value'}
      }
      return {status:200,mode:'accountData',instance:'B-blood'}
    },
    reconcile(){
      checks++
      return {verified:indices.length,setup:0,proxy:{completed:indices.length,forwardedPosts:1},
        submitted:1,executions:1,journal:0,shopEffects:0,statuses:{200:indices.length-1,422:1}}
    }
  }),/Backlog exceeded two seconds/)
  assert.equal(checks,1)
  assert.deepEqual(indices,Array.from({length:issued},(_,i)=>i))
  const stopped=read('Stopped arrivals')
  assert.equal(stopped.reconciliation,'verified')
  assert.equal(stopped.completed,issued)
  const slots=read('Occupied slots')
  assert.equal(slots.active,limit)
  assert.equal(slots.waiting,stopped.due-stopped.issued)
  assert.ok(slots.waiting>2*rate)
  assert.equal(slots.omitted,0)
  assert.deepEqual(slots.rows.map(row=>row.index),indices.filter(i=>!file(i)))
  assert.ok(slots.rows.every(row=>row.verified&&row.ageMs>=0&&row.settledMs>=0))
  assert.ok(slots.rows.slice(1).every(row=>row.mode==='accountData'&&row.status===200))
  const first=slots.rows[0]
  assert.equal(first.mode,'invalidForm')
  assert.equal(first.instance,'B-blood')
  assert.equal(first.status,422)
  assert.equal(first.handler,2188)
  assert.equal(first.ingress,0.09)
  assert.doesNotMatch(JSON.stringify(slots),/private-value/)
})

test('a late failure leaves the queue error intact and keeps request details out of diagnostics',async t=>{
  const read=capture(t)
  const latch=Promise.withResolvers()
  const rate=100,limit=66
  const timeout=setTimeout(latch.resolve,8000)
  t.after(()=>clearTimeout(timeout))
  await assert.rejects(paced({rate,total:300,limit,
    tick(n){if(n>limit+2*rate)latch.resolve()},
    async send(index){
      await latch.promise
      if(index===1)throw Error('private-reason')
      if(index===2)return {status:200,mode:'private-kind',instance:'private-route',timing:'private-field;dur=5'}
      if(index===3)return {status:200,mode:'accountData',get timing(){throw Error('private-header')}}
      return {status:303,mode:'shopForm',instance:'A-standalone'}
    }
  }),/Backlog exceeded two seconds/)
  const stopped=read('Stopped arrivals')
  assert.equal(stopped.unverified,1)
  assert.equal(stopped.issued,limit)
  assert.equal(stopped.completed,limit-1)
  const slots=read('Occupied slots')
  assert.equal(slots.active,limit)
  assert.equal(slots.rows.length,64)
  assert.equal(slots.omitted,2)
  assert.deepEqual(slots.rows.filter(r=>!r.verified).map(r=>r.index),[1])
  assert.equal(slots.rows[0].instance,'A-standalone')
  assert.equal(slots.rows[1].status,undefined)
  assert.equal(slots.rows[2].status,200)
  assert.equal(slots.rows[3].verified,true)
  assert.equal(slots.rows[3].incompleteMetadata,true)
  assert.doesNotMatch(JSON.stringify(slots),/private-/)
})
