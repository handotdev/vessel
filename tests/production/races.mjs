// Hold a transaction, then hold a committed reply. Calls in the other
// replica must obey the same revision and the same per-user operation IDs.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { constants } from 'node:http2'
import { eventually } from '../support.mjs'
import { cookie, nav, owner, replica, storage } from './lab.mjs'
import { proxy } from './proxy.mjs'

const options=(i,form,phase)=>({form,headers:{cookie:cookie(i),accept:nav,...(phase&&{'x-trial-hold':phase})}})

async function race(lab,tls,engines){
  const front=await proxy(tls,lab.assets)
  const store=storage(lab.home)
  const {db,gate,markers}=store
  const active=[]
  const marker=markers.prepare('SELECT phase FROM reached WHERE operation=?')
  const effect=db.prepare('SELECT revision FROM journal WHERE owner=? AND operation=?')
  const submissions=[]
  const check=({instance,status,body,headers},server,i,revision,error)=>{
    assert.equal(instance,server.instance)
    assert.equal(headers['x-bless-engine'],server.engine)
    assert.equal(status,error?422:200)
    assert.match(headers['cache-control'],/private, no-store/)
    assert.doesNotMatch(body,/trial=t\d+|TRIAL_DB|\bINSERT INTO\b/)
    const {data,actionData,build}=JSON.parse(body)
    assert.equal(build,server.build.id)
    assert.deepEqual(data,{owner:owner(i),revision})
    for(const token of body.matchAll(/private-member-\d+/g))assert.equal(token[0],owner(i))
    if(error)assert.deepEqual(actionData,{error})
  }
  const post=(server,i,operation,revision,phase)=>{
    front.route(server)
    submissions.push(operation)
    return front.send('/account',options(i,{operation,revision,expectedOwner:owner(i)},phase))
  }
  async function reached(server,operation,phase,revision){
    await eventually(()=>marker.get(operation),1200)
    assert.equal(marker.get(operation).phase,phase)
    assert.equal(effect.get(owner(0),operation)?.revision,revision)
    assert.equal(front.pending(server),1)
  }
  try{
    for(const [i,name] of ['A','B'].entries())
      active.push(await replica(lab.builds[name],engines[i],store,front.origin,{metrics:true}))
    const [a,b]=active

    // These actions must reach the app once each, without changing either
    // user's state. Cover missing and ambiguous fields outside the browser.
    const rejected=['mismatch','missing','duplicate','logout']
    for(const [i,id] of rejected.entries()){
      const server=i%2?a:b
      front.route(server)
      const form=new URLSearchParams(id==='logout'?{intent:id}:{operation:id,revision:'0'})
      if(id==='duplicate')form.append('expectedOwner',owner(1))
      if(id!=='missing')form.append('expectedOwner',owner(0))
      const reply=await front.send('/account',options(1,form))
      assert.equal(reply.status,409,id+' must not affect the second account')
      assert.equal(reply.instance,server.instance)
      assert.equal(reply.headers['set-cookie'],undefined)
      assert.match(reply.headers['cache-control'],/no-store/)
      assert.doesNotMatch(reply.body,/private-member-|trial=t/)
      assert.equal(JSON.parse(reply.body).error.status,409)
    }
    for(const table of ['journal','attempts'])
      assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,0)
    assert.equal(db.prepare('SELECT count(*) AS n FROM members WHERE expires>unixepoch() AND revision=0').get().n,2)

    // Both writes are in flight on separate replicas before the winning
    // transaction commits. Only one of the two can advance revision zero.
    gate.exec('BEGIN IMMEDIATE')
    const winner=post(b,0,'winner',0,'before')
    await reached(b,'winner','before',undefined)
    const loser=post(a,0,'loser',0)
    await eventually(()=>front.pending(a)===1,750)
    assert.equal(front.pending(b),1)
    assert.equal(effect.get(owner(0),'winner'),undefined)
    gate.exec('ROLLBACK')
    const [first,stale]=await Promise.all([winner,loser])
    check(first,b,0,1)
    check(stale,a,0,1,'Stale revision')
    assert.equal(effect.get(owner(0),'loser'),undefined)

    // The first reply is held *inside* A. B handles the same intent, a
    // conflicting revision and the same ID in a different account.
    gate.exec('BEGIN IMMEDIATE')
    const original=post(a,0,'shared-id',1,'after')
    await reached(a,'shared-id','after',2)
    check(await post(b,0,'shared-id',1),b,0,2)
    check(await post(b,0,'shared-id',2),b,0,2,'Conflicting operation')
    check(await post(b,1,'shared-id',0),b,1,1)
    assert.equal(front.pending(a),1)
    gate.exec('ROLLBACK')
    check(await original,a,0,2)

    // A disconnected caller cannot infer rollback from the missing reply.
    // Confirm the committed result on both replicas without resubmission.
    gate.exec('BEGIN IMMEDIATE')
    front.route(b)
    submissions.push('disconnected')
    const request=front.start('/account',options(0,{operation:'disconnected',revision:2,expectedOwner:owner(0)},'after'))
    let answered=false
    request.on('response',()=>{answered=true})
    await reached(b,'disconnected','after',3)
    const closed=once(request,'close')
    request.close(constants.NGHTTP2_CANCEL)
    await closed
    await eventually(()=>front.stats.incomplete===1&&front.pending(b)===0,750)
    assert.equal(answered,false)
    gate.exec('ROLLBACK')
    for(const server of active){
      front.route(server)
      for(const [i,revision] of [3,1].entries())
        check(await front.send('/account',options(i)),server,i,revision)
    }

    const executed=db.prepare('SELECT operation FROM executions').all().map(r=>r.operation)
    const attempts=db.prepare('SELECT operation FROM attempts').all().map(r=>r.operation)
    assert.deepEqual(executed.sort(),[...rejected,...submissions].sort())
    assert.deepEqual(attempts.sort(),submissions.slice().sort())
    const journal=db.prepare('SELECT owner,operation,revision FROM journal ORDER BY rowid').all()
    assert.deepEqual(journal.map(r=>[r.owner,r.operation,r.revision]),[
      [owner(0),'winner',1],[owner(0),'shared-id',2],[owner(1),'shared-id',1],[owner(0),'disconnected',3]
    ])
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    const p=front.stats
    assert.ok(p.peak>=2)
    assert.deepEqual([p.posts,p.forwardedPosts,p.incomplete,p.failed,p.wrongEngine],[11,11,1,0,0])
    assert.deepEqual(p.statuses,{200:8,409:4,422:2})
    assert.deepEqual(p.routed,{[a.instance]:6,[b.instance]:9})
    assert.deepEqual(p.engines,{[a.instance]:6,[b.instance]:8})
    return {engines,readinessRequests:active.length,submissions:submissions.length+rejected.length,executions:executed.length,
      attempts:attempts.length,effects:journal.length,cancelledCommitted:1,finalRevisions:[3,1],proxy:p}
  }finally{
    if(gate.isTransaction)gate.exec('ROLLBACK')
    await front.close()
    try{await Promise.all(active.map(s=>s.close()))}
    finally{store.close()}
  }
}

export async function races(lab,tls){
  const results=[]
  for(const a of ['blood','standalone'])for(const b of ['blood','standalone']){
    const row=await race(lab,tls,[a,b])
    results.push(row)
    console.log('Verified',a,'and',b,'overlapping writes, owner-scoped duplicates and committed cancellation')
  }
  return results
}
