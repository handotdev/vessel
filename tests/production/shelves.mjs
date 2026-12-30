// Check expiry, bounded cleanup and atomic promotion on a shared store.
// Use real cookies. SQL observations never supply an identity to a client.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { eventually } from '../support.mjs'
import { nav, replica, storage } from './lab.mjs'
import { proxy } from './proxy.mjs'

const limit=16384
const slug='blue-hour'

export function sessionKey(cookie){
  assert.ok(/^runout=[a-f0-9]{48}(?:; |$)/.test(cookie))
  return cookie.slice(7,55)
}

// Return the complete browser header. Never rebuild an identity from
// the database and never count two names for one key as two sessions.
export function reservation(headers,{legacy=false,previous=''}={}){
  const values=headers['set-cookie']
  const expired=previous.match(/runout_tab_[a-f0-9]{24}(?==)/g)??[]
  assert.equal(values?.length,(legacy?1:2)+expired.length,'Check the shelf and its tab cookie')
  assert.ok(/^runout=[a-f0-9]{48}; HttpOnly; Path=\/; SameSite=Lax; Max-Age=2592000; Secure$/.test(values[0]),
    'Check the shelf cookie and the configured HTTPS origin')
  const first=values[0].split(';')[0]
  if(legacy)return first
  assert.ok(/^runout_tab_[a-f0-9]{24}=/.test(values[1]))
  assert.ok(values[1].slice(values[1].indexOf('='))===values[0].slice(6),'Tab cookie must have the same key, flags and lifetime')
  for(const [i,name] of expired.entries()){
    assert.ok(values[2+i]===name+'=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0; Secure')
    assert.ok(!values[1].startsWith(name+'='))
  }
  return first+'; '+values[1].split(';')[0]
}

async function limits(lab,tls,engines){
  const store=storage(lab.home)
  const front=await proxy(tls,lab.assets)
  const servers=[]
  let shop,posts=0
  const count=table=>shop.prepare('SELECT count(*) AS n FROM '+table).get().n
  function check(reply,status){
    assert.equal(reply.status,status)
    assert.equal(reply.headers['x-bless-engine'],reply.instance.split('-')[1])
    assert.match(reply.headers['cache-control'],/no-store/)
    assert.doesNotMatch(reply.body,/runout=|[0-9a-f]{48}|INSERT INTO|first_saves|pending_shelves|shelf store refused/)
  }
  const read=async(cookie,want,issue=false)=>{
    const reply=await front.send('/saved',{headers:{accept:nav,...(cookie&&{cookie})}})
    check(reply,200)
    assert.deepEqual(JSON.parse(reply.body).data.initial,want)
    if(issue)return reservation(reply.headers,{previous:cookie})
    assert.equal(reply.headers['set-cookie'],undefined)
  }
  async function post(cookie,status,intent='save'){
    posts++
    const reply=await front.send('/',{headers:{accept:'text/html',...(cookie&&{cookie})},form:{slug,intent}})
    check(reply,status)
    assert.equal(reply.headers['set-cookie'],undefined)
    if(status===303)assert.equal(reply.headers.location,'/')
    return reply.instance
  }
  try{
    for(const [i,name] of ['A','B'].entries()){
      servers.push(await replica(lab.builds[name],engines[i],store,front.origin,{metrics:true}))
    }
    const [a,b]=servers
    const unknown='runout='+'0'.repeat(48)
    front.route(a)
    const old=await read(unknown,[],true)
    assert.ok(sessionKey(old)!==sessionKey(unknown))
    shop=new DatabaseSync(store.shop,{timeout:1500})
    front.route(b)
    await read(old,[])
    await post('',401)
    await post(unknown,409)
    await post(old,409,'remove')
    assert.equal(count('pending_shelves'),1)
    assert.equal(count('sessions'),0)
    shop.exec('UPDATE pending_shelves SET expires=0')
    await post(old,409)
    const live=await read(old,[],true)
    assert.ok(sessionKey(live)!==sessionKey(old))
    front.route(a)
    await read(live,[])
    // Fail after the pending key has been claimed. The transaction must
    // put the original key back and retain no session or first-save row.
    shop.exec("CREATE TRIGGER fail_save BEFORE INSERT ON picks BEGIN SELECT RAISE(ABORT,'shelf store refused'); END")
    await post(live,500)
    const rolledBack=['pending_shelves','sessions','first_saves','picks'].map(count)
    assert.deepEqual(rolledBack,[1,0,0,0])
    shop.exec('DROP TRIGGER fail_save')
    await read(live,[])
    front.route(a,b)
    const writers=await Promise.all([post(live,303),post(live,303)])
    assert.deepEqual(writers,[a.instance,b.instance])
    const duplicated=['pending_shelves','sessions','first_saves','picks'].map(count)
    assert.deepEqual(duplicated,[0,1,1,1])
    await read(live,[slug])
    shop.exec('UPDATE sessions SET expires=0')
    await post(live,409)
    const renewed=await read(live,[],true)
    assert.ok(sessionKey(renewed)!==sessionKey(live))
    await post(renewed,303)
    assert.deepEqual(['sessions','first_saves','picks'].map(count),[1,1,1])

    // Fill the pending pool without generating 16k additional requests.
    // Existing shoppers can still read and change their saved records.
    shop.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<${limit})
      INSERT INTO pending_shelves SELECT printf('%048x',i),unixepoch()+1800 FROM n`)
    const busy=await front.send('/saved',{headers:{accept:nav}})
    check(busy,503)
    assert.equal(busy.headers['retry-after'],'60')
    assert.equal(busy.headers['set-cookie'],undefined)
    const full=count('pending_shelves')
    assert.equal(full,limit)
    await read(renewed,[slug])
    await post(renewed,303,'remove')
    await read(renewed,[])
    // The last available slot must go to exactly one visitor. Hold the
    // writer lock until each process has a live request, then release it.
    shop.exec('DELETE FROM pending_shelves WHERE rowid = (SELECT min(rowid) FROM pending_shelves)')
    const lastSlot={before:count('pending_shelves')}
    assert.equal(lastSlot.before,limit-1)
    front.route(a,b)
    shop.exec('BEGIN IMMEDIATE')
    const attempts=Promise.all(servers.map(()=>front.send('/saved',{headers:{accept:nav}})))
    attempts.catch(()=>{})
    try{
      await eventually(()=>front.pending(a)===1&&front.pending(b)===1,1000)
      lastSlot.pending=servers.map(s=>front.pending(s))
    }finally{shop.exec('ROLLBACK')}
    const arrivals=await attempts
    lastSlot.status=arrivals.map(r=>r.status)
    assert.deepEqual([...lastSlot.status].sort(),[200,503])
    assert.deepEqual(arrivals.map(r=>r.instance),[a.instance,b.instance])
    const admitted=arrivals.find(r=>r.status===200)
    const refused=arrivals.find(r=>r.status===503)
    check(admitted,200)
    check(refused,503)
    assert.equal(refused.headers['retry-after'],'60')
    assert.equal(refused.headers['set-cookie'],undefined)
    assert.deepEqual(JSON.parse(admitted.body).data.initial,[])
    const winner=reservation(admitted.headers)
    assert.equal(new Set([winner,old,live,renewed].map(sessionKey)).size,4)
    lastSlot.after=count('pending_shelves')
    assert.equal(lastSlot.after,limit)
    await read(winner,[])
    await read(winner,[])

    shop.exec('UPDATE pending_shelves SET expires=0 WHERE rowid IN (SELECT rowid FROM pending_shelves LIMIT 128)')
    const fresh=await read('',[],true)
    assert.ok(sessionKey(fresh)!==sessionKey(renewed))
    const retained=count('pending_shelves')
    assert.equal(retained,limit-64+1)
    await read(fresh,[])
    assert.equal(count('picks'),0)
    assert.equal(count('first_saves'),1)
    assert.equal(shop.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.equal(shop.prepare('PRAGMA foreign_key_check').get(),undefined)
    const executions=store.db.prepare('SELECT count(*) AS n FROM executions').get().n
    const p=front.stats
    assert.deepEqual([p.posts,p.forwardedPosts,executions],[posts,posts,posts])
    assert.deepEqual([p.completed,p.forwarded,p.wrongEngine,p.failed,p.incomplete],[p.requests,p.requests,0,0,0])
    assert.deepEqual(p.routed,p.engines)
    return {engines,posts,executions,writers,rolledBack,duplicated,full,retained,lastSlot,readinessRequests:servers.length,proxy:p}
  }finally{
    await front.close()
    try{await Promise.all(servers.map(s=>s.close()))}
    finally{shop?.close();store.close()}
  }
}

export async function shelves(lab,tls){
  const cases=[]
  for(const engines of [['blood','standalone'],['standalone','blood']]){
    const row=await limits(lab,tls,engines)
    cases.push(row)
    console.log('Verified first-save conflicts, storage failure, expiry, capacity and recovery',engines,row.proxy.statuses)
  }
  return cases
}
