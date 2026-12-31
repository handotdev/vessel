// The ledger WAL still serves readers while a different process has the
// writer lock. Exercise a long but recoverable hold, a refusal, and recovery
// on the very same worker. Nothing resubmits a form after an uncertain reply.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { eventually } from '../support.mjs'
import { liveOnlyBaseline } from './baseline.mjs'
import { cookie, nav, owner, prepare, replica, storage } from './lab.mjs'
import { certificate, proxy } from './proxy.mjs'
import { now, round } from './measure.mjs'
import { reservation, sessionKey } from './shelves.mjs'

// Exercise an exhausted migration wait before the first shelf request.
// The same replica must reopen the store for the normal shelf drill.
async function coldStart(front,store,server){
  const lock=new DatabaseSync(store.shop)
  try{
    lock.exec('PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE')
    const start=now()
    const reply=await front.send('/saved',{headers:{accept:nav}})
    const ms=round(now()-start)
    assert.equal(reply.instance,server.instance)
    assert.equal(reply.headers['x-bless-engine'],server.engine)
    assert.equal(reply.headers['set-cookie'],undefined)
    assert.match(reply.headers['cache-control'],/no-store/)
    assert.doesNotMatch(reply.body,/TRIAL_|SQLITE|CREATE TABLE|runout=/i)
    const tables=lock.prepare('SELECT count(*) n FROM sqlite_schema').get().n
    return {status:reply.status,retry:reply.headers['retry-after'],ms,tables}
  }finally{lock.close()}
}

async function shelf(front,store,server){
  const open=()=>front.send('/saved',{headers:{accept:nav}})
  const token=reservation((await open()).headers)
  const other=reservation((await open()).headers)
  const db=new DatabaseSync(store.shop)
  const write=intent=>front.send('/',{headers:{cookie:token,accept:'text/html'},form:{intent,slug:'blue-hour'}})
  async function read(cookie){
    const start=now()
    const r=await front.send('/saved',{headers:{cookie,accept:nav}})
    assert.equal(r.status,200)
    assert.equal(r.headers['set-cookie'],undefined)
    return {picked:JSON.parse(r.body).data.initial,ms:round(now()-start)}
  }
  try{
    const posts=front.stats.forwardedPosts
    db.exec('BEGIN IMMEDIATE')
    const heldAt=now()
    const save=write('save')
    await eventually(()=>front.stats.forwardedPosts===posts+1)
    const fresh=open()
    await wait(70)
    const lookup=read(other)
    const [first,created,during,heldMs]=await Promise.all([save,fresh,lookup,wait(Math.max(0,1700-(now()-heldAt))).then(()=>{
      db.exec('ROLLBACK')
      return round(now()-heldAt)
    })])
    const original=await read(token)
    db.exec('BEGIN IMMEDIATE')
    const stuckAt=now()
    const stuck=await write('remove')
    const refusedMs=round(now()-stuckAt)
    db.exec('ROLLBACK')
    const retained=await read(token)
    const recovered=await write('remove')
    const end=await read(token)
    for(const reply of [first,created,stuck,recovered]){
      assert.equal(reply.instance,server.instance)
      assert.equal(reply.headers['x-bless-engine'],server.engine)
      assert.match(reply.headers['cache-control'],/no-store/)
      assert.doesNotMatch(reply.body,/TRIAL_|SQLITE|INSERT INTO|runout=/)
    }
    if(created.status===200)assert.equal(new Set([token,other,reservation(created.headers)].map(sessionKey)).size,3)
    const counts=['pending_shelves','sessions','first_saves','picks'].map(table=>db.prepare('SELECT count(*) n FROM '+table).get().n)
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    return {heldMs,refusedMs,save:first.status,open:created.status,during,original,refused:stuck.status,retry:stuck.headers['retry-after'],
      retained,recovery:recovered.status,end,counts}
  }finally{
    if(db.isTransaction)db.exec('ROLLBACK')
    db.close()
  }
}

async function exercise(lab,tls,name,engine){
  const front=await proxy(tls,lab.assets)
  const store=storage(lab.home)
  const {db}=store
  let server
  try{
    server=await replica(lab.builds[name],engine,store,front.origin,{metrics:true})
    front.route(server)
    async function call(i,operation,revision){
      const started=now()
      const form=operation?{operation,revision,expectedOwner:owner(i)}:undefined
      const {body,status,instance,headers}=await front.send('/account',{form,headers:{cookie:cookie(i),accept:nav}})
      assert.equal(instance,server.instance)
      assert.equal(headers['x-bless-engine'],engine)
      assert.match(headers['cache-control'],/no-store/)
      assert.doesNotMatch(body,/TRIAL_|SQLITE|INSERT INTO|trial=t/)
      for(const found of body.matchAll(/private-member-\d+/g))assert.equal(found[0],owner(i))
      const result={status,ms:round(now()-started)}
      if(status===200){
        const page=JSON.parse(body)
        assert.equal(page.build,server.build.id)
        assert.equal(page.data.owner,owner(i))
        result.revision=page.data.revision
      }else result.retry=headers['retry-after']??null
      return result
    }
    // Warm the worker and database before starting the clock.
    assert.equal((await call(0)).revision,0)
    db.exec('BEGIN IMMEDIATE')
    const holdStart=now()
    const first=call(0,'slow',0)
    await eventually(()=>front.stats.forwardedPosts===1)
    const second=call(1,'queued',0)
    await eventually(()=>front.stats.forwardedPosts===2)
    await wait(70)
    const read=call(1)
    const held=await Promise.allSettled([first,second,read,wait(Math.max(0,1700-(now()-holdStart))).then(()=>{
      db.exec('ROLLBACK')
      return round(now()-holdStart)
    })])
    for(const part of held)if(part.status==='rejected')throw part.reason
    const [slow,queued,during,heldMs]=held.map(part=>part.value)
    db.exec('BEGIN IMMEDIATE')
    const refused=await call(0,'refused',1)
    db.exec('ROLLBACK')
    const recovered=await call(0,'recovered',1)
    const final=await Promise.all([call(0),call(1)])
    const records=Object.fromEntries(['executions','attempts','journal'].map(table=>[table,
      db.prepare('SELECT operation FROM '+table+' ORDER BY operation').all().map(r=>r.operation)]))
    const denied=store.markers.prepare('SELECT operation FROM denied').all().map(r=>r.operation)
    const cold=await coldStart(front,store,server)
    const shop=await shelf(front,store,server)
    const p=front.stats
    assert.deepEqual([p.posts,p.forwardedPosts,p.incomplete,p.failed,p.wrongEngine],[7,7,0,0,0])
    shop.executions=db.prepare("SELECT operation FROM executions WHERE operation IN ('save','remove') ORDER BY rowid")
      .all().map(r=>r.operation)
    assert.deepEqual(shop.executions,['save','remove','remove'])
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    return {instance:server.instance,readinessRequests:1,heldMs,slow,queued,during,refused,recovered,final,records,denied,cold,shop,proxy:p}
  }finally{
    if(db.isTransaction)db.exec('ROLLBACK')
    await front.close()
    try{await server?.close()}finally{store.close()}
  }
}

export async function contention(lab,tls){
  const results=[]
  for(const name of ['B','A'])for(const engine of ['standalone','blood']){
    const row=await exercise(lab,tls,name,engine)
    results.push(row)
    console.log('Ledger contention',JSON.stringify(row))
  }
  verifyContention(results,lab.report.builds.A)
  return results
}

// An unrelated WAL reader should get a turn well before a long writer
// acquires the lock. Include the local TLS proxy and the worker in this budget.
export function verifyContention(results,previous){
  assert.deepEqual(results.map(r=>r.instance),['B-standalone','B-blood','A-standalone','A-blood'])
  let longestRead=0
  for(const {instance,readinessRequests,slow,queued,during,refused,recovered,final,records,denied,heldMs,cold,shop,proxy:p} of results){
    // The published executable lacks cooperative admission. It still has
    // to complete in a single lock turn. Both candidate engines and the
    // previous Node renderer must meet the tighter reader budget.
    const readBudgetMs=instance==='A-standalone'&&liveOnlyBaseline(previous)?600:200
    assert.equal(readinessRequests,1)
    assert.deepEqual([p.requests,p.forwarded,p.completed,p.incomplete,p.posts,p.forwardedPosts,p.failed,p.wrongEngine,p.assets],
      [19,19,19,0,7,7,0,0,0])
    assert.deepEqual(p.routed,{[instance]:19})
    assert.deepEqual(p.engines,p.routed)
    assert.deepEqual(p.statuses,{200:14,303:2,503:3})
    assert.deepEqual([cold.status,cold.retry,cold.tables],[503,'1',0])
    assert.ok(cold.ms>=1400&&cold.ms<2000)
    assert.ok(p.peak>=3&&p.peak<=18)
    assert.deepEqual(shop.executions,['save','remove','remove'])
    assert.ok(shop.heldMs>=1680&&shop.heldMs<2600)
    assert.ok(shop.refusedMs>=1800&&shop.refusedMs<3000)
    assert.deepEqual([shop.save,shop.open],[303,200],instance+' must save and open another shelf during a long write')
    assert.deepEqual(shop.during.picked,[])
    assert.ok(shop.during.ms<readBudgetMs,instance+' blocked another shelf for '+shop.during.ms+' ms')
    assert.deepEqual(shop.original.picked,['blue-hour'])
    assert.deepEqual([shop.refused,shop.retry],[503,'1'])
    assert.deepEqual(shop.retained.picked,['blue-hour'])
    assert.equal(shop.recovery,303)
    assert.deepEqual(shop.end.picked,[])
    assert.deepEqual(shop.counts,[2,1,1,0])
    assert.ok(heldMs>=1680&&heldMs<2600)
    for(const read of [during,shop.during,shop.original,shop.retained,shop.end,recovered,...final])
      assert.ok(read.ms>0&&read.ms<1000)
    for(const read of [during,recovered,...final])assert.equal(read.status,200)
    longestRead=Math.max(longestRead,during.ms,shop.during.ms)
    assert.equal(slow.status,200,instance+' must survive a 1.7 second writer')
    for(const result of [slow,queued]){
      assert.equal(result.status,200)
      assert.equal(result.revision,1)
      assert.ok(result.ms>=1400&&result.ms<2600)
    }
    assert.equal(during.revision,0)
    assert.ok(during.ms<readBudgetMs,instance+' blocked another account for '+during.ms+' ms')
    assert.equal(refused.status,503)
    assert.deepEqual(denied,['refused'])
    assert.equal(refused.retry,'1')
    assert.ok(refused.ms>=1800&&refused.ms<3000)
    assert.equal(recovered.revision,2)
    assert.ok(recovered.ms<750)
    assert.deepEqual(final.map(r=>r.revision),[2,1])
    assert.deepEqual(Object.keys(records).sort(),['attempts','executions','journal'])
    for(const ids of Object.values(records))assert.deepEqual(ids,['queued','recovered','slow'])
  }
  return {cases:results.length,requests:76,probes:4,posts:28,plannedRefusals:12,longestRead}
}

if(import.meta.main){
  const {values:{from}}=parseArgs({options:{from:{type:'string'}}})
  const lab=prepare({from,variant:false})
  try{await contention(lab,certificate(lab.home))}finally{lab.cleanup()}
}
