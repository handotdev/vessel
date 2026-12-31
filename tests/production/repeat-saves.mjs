// Return an existing shelf to the previous server after two confirmed
// changes on standalone. Use real browser cookies and restart each server
// before it reads changes made by the other. No request is retried.
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {timings,verifyWorker} from './audit.mjs'
import {storage,replica,nav} from './lab.mjs'
import {paced,tailTimings} from './measure.mjs'
import {proxy} from './proxy.mjs'
import {reservation,sessionKey} from './shelves.mjs'
import {stop} from './soak.mjs'
import {checkTestSpace} from './space.mjs'
import {verifyShopData} from './views.mjs'

const item=i=>i%2?'blue-hour':'after-rain'
const phases=[
  ['reserve','A'],['save','B'],['read','A'],['remove','B'],['read','A'],
  ['save','A','restart'],['read','B','restart'],['remove','A'],['read','B']
]
const engineOf={A:'blood',B:'standalone'}
const count=(db,table)=>db.prepare('SELECT count(*) n FROM '+table).get().n

// Check every transition as well as the final picks. Two incorrect writes
// could cancel out and leave the final row count unchanged.
export function shelfHistory(db,ids,changes){
  const users=ids.size
  const events=new Uint32Array(users)
  const picks=new Uint32Array(users)
  let invalid=0,observed=0,mismatch=0
  for(const row of db.prepare('SELECT * FROM changes ORDER BY rowid').iterate()){
    const i=ids.get(row.session)
    observed++
    if(i===undefined||row.slug!==item(i)||row.saved!==++events[i]%2)invalid++
  }
  for(const row of db.prepare('SELECT session,slug FROM picks').iterate()){
    const i=ids.get(row.session)
    if(i===undefined||row.slug!==item(i)||++picks[i]>1)invalid++
  }
  for(const {session,slug} of db.prepare('SELECT session,slug FROM first_saves').iterate()){
    const i=ids.get(session)
    if(i===undefined||slug!==item(i))invalid++
  }
  for(const table of ['pending_shelves','sessions']){
    for(const {id} of db.prepare('SELECT id FROM '+table).iterate())if(!ids.has(id))invalid++
  }
  for(let i=0;i<users;i++)if(events[i]!==changes||picks[i]!==changes%2)mismatch++
  return {observed,invalid,mismatch,active:count(db,'sessions'),reserved:count(db,'pending_shelves'),
    first:count(db,'first_saves'),picks:count(db,'picks')}
}

function expected(users,changes){
  const rows=users*changes
  return {sent:rows,received:rows,forwarded:rows,executions:rows,saves:Math.ceil(changes/2)*users,
    removes:Math.floor(changes/2)*users,observed:rows,invalid:0,mismatch:0,
    active:changes?users:0,reserved:changes?0:users,first:changes?users:0,picks:changes%2?users:0}
}

export async function repeatSaves(lab,tls,{users,rate,limit}){
  const store=storage(lab.home,2)
  const tokens=[],ids=new Map(),sides={},launches=[],samples=[],processes={A:0,B:0}
  let front,db,changes=0,sent=0,received=0,step=0
  function reconcile(){
    const n=operation=>store.db.prepare('SELECT count(*) n FROM executions WHERE operation=?').get(operation).n
    return {sent,received,forwarded:front.stats.forwardedPosts,executions:count(store.db,'executions'),
      saves:n('save'),removes:n('remove'),...shelfHistory(db,ids,changes)}
  }
  const begin=async name=>{
    sides[name]=await replica(lab.builds[name],engineOf[name],store,front.origin,{metrics:'workers',generation:++processes[name]})
  }
  const end=async name=>{
    const server=sides[name]
    const result=await stop(server)
    launches.push({name,completedSteps:step,readinessRequests:1,result})
    delete sides[name]
  }
  try{
    front=await proxy(tls,lab.assets)
    await begin('A')
    await begin('B')
    for(const [mode,slot,restart] of phases){
      checkTestSpace(lab.home,'shelf '+mode+' on '+slot)
      if(restart){
        // Retire the old process while its peer is available. A new
        // connection must see previously committed state in the same WAL.
        front.route(sides[slot==='A'?'B':'A'])
        await end(slot)
        await begin(slot)
      }
      const server=sides[slot],write=mode==='save'||mode==='remove'
      front.route(server)
      const send=async i=>{
        const headers={accept:write?'text/html':nav}
        if(mode!=='reserve')headers.cookie=tokens[i]
        if(write)sent++
        const reply=await front.send(mode==='read'?'/saved':'/',{headers,
          form:write?{slug:item(i),intent:mode}:undefined})
        if(write)received++
        const {instance,status,body}=reply
        assert.equal(status,write?303:200,'Unexpected HTTP '+status+' on '+mode+' for visitor '+i+' on '+slot)
        assert.equal(instance,server.instance)
        assert.equal(reply.headers['x-bless-engine'],engineOf[slot])
        assert.match(reply.headers['cache-control'],/no-store/)
        assert.ok(!/private-member-|trial=t\d|runout=|[a-f0-9]{48}|node:sqlite|first_saves|pending_shelves|TRIAL_DB/.test(body),
          'Private information in shelf response')
        if(mode!=='reserve')assert.ok(!reply.headers['set-cookie'],'A saved shelf received new cookies')
        if(write)assert.equal(reply.headers.location,'/')
        else{
          assert.match(reply.headers['content-type'],/application\/json/)
          const state=JSON.parse(body)
          assert.equal(state.build,server.build.id)
          verifyShopData(mode==='read'?'saved':'homeData',state.data,changes%2?[item(i)]:[])
          if(mode==='reserve'){
            const cookie=reservation(reply.headers)
            const key=sessionKey(cookie)
            assert.ok(!ids.has(key))
            ids.set(key,i)
            tokens[i]=cookie
          }
        }
        return {mode,status,instance,timing:reply.headers['server-timing']}
      }
      const timing=await paced({rate,total:users,limit,tails:tailTimings(),send})
      assert.equal(front.inflight,0)
      if(mode==='reserve'){
        assert.equal(ids.size,users)
        db=new DatabaseSync(store.shop)
        db.exec('CREATE TABLE changes(session TEXT,slug TEXT,saved INTEGER) STRICT;'+
          'CREATE TRIGGER saved AFTER INSERT ON picks BEGIN INSERT INTO changes VALUES(new.session,new.slug,1); END;'+
          'CREATE TRIGGER removed AFTER DELETE ON picks BEGIN INSERT INTO changes VALUES(old.session,old.slug,0); END;')
      }
      if(write)changes++
      const counts=reconcile()
      assert.deepEqual(counts,expected(users,changes))
      samples.push({mode,slot,timing,counts,changes})
      console.log('Step',++step,mode,server.instance,'confirmed',timing.total,'changes',counts.observed)
    }
    front.route()
    await end('A')
    await end('B')
    assert.equal(count(store.db,'journal'),0)
    for(const sql of [db,store.db]){
      assert.equal(sql.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
      assert.equal(sql.prepare('PRAGMA foreign_key_check').get(),undefined)
    }
    return {users,rate,limit,processes,samples,launches,proxy:front.stats,integrity:true}
  }catch(error){
    try{if(db)console.error('Observed after stop',JSON.stringify(reconcile()))}
    catch{console.error('Cannot reconcile every change on this attempt')}
    throw error
  }finally{
    try{db?.close()}finally{
      try{await front?.close()}finally{
        try{await Promise.all(Object.values(sides).map(s=>s.close()))}finally{store.close()}
      }
    }
  }
}

export function reviewSaves(r,{users,rate,limit}){
  assert.equal(r.users,users)
  assert.equal(r.rate,rate)
  assert.equal(r.limit,limit)
  assert.equal(r.integrity,true)
  assert.deepEqual(r.processes,{A:2,B:2})
  assert.equal(r.samples.length,phases.length)
  let changes=0,end=0
  const assignments={}
  for(const [index,[mode,slot]] of phases.entries()){
    const s=r.samples[index],write=mode==='save'||mode==='remove'
    assert.equal(s.mode,mode)
    assert.equal(s.slot,slot)
    if(write)changes++
    assert.equal(s.changes,changes)
    timings(s.timing,{rate,limit:r.limit},users/rate)
    assert.ok(Date.parse(s.timing.start)>=end)
    end=Date.parse(s.timing.start)+s.timing.wallMs
    assert.deepEqual(Object.keys(s.timing.byWork),[mode])
    assert.equal(s.timing.byWork[mode].count,users)
    assert.deepEqual(s.timing.statuses,{[write?303:200]:users})
    assert.deepEqual(s.counts,expected(users,changes))
    const key=slot+'-'+engineOf[slot]
    assignments[key]=(assignments[key]||0)+users
  }
  const p=r.proxy
  for(const field of ['requests','completed','forwarded'])assert.equal(p[field],9*users)
  for(const field of ['posts','forwardedPosts'])assert.equal(p[field],4*users)
  assert.deepEqual(p.statuses,{200:5*users,303:4*users})
  assert.deepEqual(p.routed,assignments)
  assert.deepEqual(p.engines,assignments)
  for(const k of ['wrongEngine','failed','incomplete','assets'])assert.equal(p[k],0)
  assert.deepEqual(r.launches.map(row=>[row.name,row.completedSteps]),[['A',5],['B',6],['A',9],['B',9]])
  for(const row of r.launches){
    verifyWorker(row.result,engineOf[row.name])
    assert.equal(row.readinessRequests,1)
  }
  return {users,requests:p.completed,changes:p.posts,readinessRequests:r.launches.length}
}
