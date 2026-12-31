// A quiesced backup of the rehearsal app. The pair of database snapshots
// belongs to a single maintenance window. Never restore over a live WAL.
import assert from 'node:assert/strict'
import { constants, copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { digest, eventually, json } from '../support.mjs'
import { cookie, nav, owner, replica, storage } from './lab.mjs'
import { proxy } from './proxy.mjs'
import { reservation, sessionKey } from './shelves.mjs'

const files=['ledger','shop']
function read(file,query){
  const source=new DatabaseSync(file,{readOnly:true})
  try{
    assert.equal(source.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.equal(source.prepare('PRAGMA foreign_key_check').get(),undefined)
    return query(source)
  }finally{source.close()}
}

function rows(store){
  const tables={ledger:['members','executions','attempts','journal'],
    shop:['sessions','picks','releases','pending_shelves','first_saves']}
  return files.map(key=>read(store[key],db=>tables[key].map(table=>
    db.prepare('SELECT * FROM '+table).all().map(row=>JSON.stringify(row)).sort())))
}

function capture(store,folder){
  mkdirSync(folder,{mode:0o700})
  const manifest={}
  for(const key of files){
    const target=join(folder,key+'.sqlite')
    // VACUUM INTO includes committed WAL pages even while the observer is open.
    read(store[key],source=>source.prepare('VACUUM INTO ?').run(target))
    manifest[key]=digest(target)
  }
  writeFileSync(join(folder,'snapshot.json'),JSON.stringify(manifest)+'\n',{flag:'wx',mode:0o600})
  return digest(join(folder,'snapshot.json'))
}

function restore(store,folder,seal){
  const manifest=join(folder,'snapshot.json')
  assert.equal(digest(manifest),seal,'Unverified snapshot manifest')
  const hashes=json(manifest)
  const restored=join(store.folder,'restore')
  mkdirSync(restored,{mode:0o700})
  const targets={}
  for(const key of files){
    const src=join(folder,key+'.sqlite'),dest=join(restored,key+'.sqlite')
    assert.equal(digest(src),hashes[key])
    copyFileSync(src,dest,constants.COPYFILE_EXCL)
    assert.equal(digest(dest),hashes[key])
    read(dest,()=>{})
    targets[key]=dest
  }
  return {folder:store.folder,...targets,env:{...store.env,TRIAL_DB:targets.ledger,
    BLESS_SHOP_DB:targets.shop,VESSEL_SHOP_DB:targets.shop}}
}

export async function operator(lab,tls,engine){
  const front=await proxy(tls,lab.assets)
  const store=storage(lab.home)
  const servers=[],picks=['blue-hour','after-rain'],sessions=[]
  const start=async(name,target=store)=>{
    const server=await replica(lab.builds[name],engine,target,front.origin)
    servers.push(server)
    return server
  }
  const drain=async server=>{
    await eventually(()=>!front.pending(server))
    await server.close()
  }
  const verify=async revisions=>{
    for(const [i,revision] of revisions.entries()){
      const view=await front.send('/account',{headers:{cookie:cookie(i),accept:nav}})
      assert.equal(view.status,200)
      assert.deepEqual(JSON.parse(view.body).data,{owner:owner(i),revision})
      const saved=await front.send('/saved',{headers:{cookie:sessions[i],accept:nav}})
      assert.equal(saved.status,200)
      assert.deepEqual(JSON.parse(saved.body).data.initial,[picks[i]])
    }
  }
  let submitted=0
  const post=(path,form,headers={})=>{
    submitted++
    return front.send(path,{form,headers})
  }
  const reserve=async()=>{
    const reply=await front.send('/',{headers:{accept:nav}})
    assert.equal(reply.status,200)
    assert.deepEqual(JSON.parse(reply.body).data.initial,[])
    return reservation(reply.headers)
  }
  try{
    const old=await start('A')
    front.route(old)
    for(const [i,slug] of picks.entries()){
      const token=await reserve()
      const r=await post('/',{intent:'save',slug},{cookie:token})
      assert.equal(r.status,303)
      assert.equal(r.headers['set-cookie'],undefined)
      sessions.push(token)
      const change=await post('/account',{operation:'record-'+i,revision:0,expectedOwner:owner(i)},{cookie:cookie(i),accept:nav})
      assert.equal(change.status,200)
    }
    assert.ok(sessionKey(sessions[0])!==sessionKey(sessions[1]))
    const candidate=await start('B')
    front.route(old,candidate)
    await verify([1,1])
    front.route(candidate)
    await drain(old)
    await verify([1,1])
    // A third tab has a first form open when the maintenance window
    // begins. The restored database must remember its pending key too.
    const pending=await reserve()
    assert.ok(!sessions.map(sessionKey).includes(sessionKey(pending)))
    // Block new requests before stopping the last writer. A deliberate
    // maintenance probe never reaches a backend.
    front.route()
    const maintenance=await front.send('/health')
    assert.equal(maintenance.status,503)
    assert.equal(maintenance.headers['cache-control'],'no-store')
    assert.equal(maintenance.headers['retry-after'],'1')
    await drain(candidate)
    assert.equal(front.inflight,0)
    const original=rows(store)
    const folder=join(store.folder,'backup')
    const seal=capture(store,folder)
    assert.throws(()=>restore(store,folder,'mismatch'),/Unverified snapshot/)
    const restored=restore(store,folder,seal)
    assert.deepEqual(rows(restored),original)
    const rollback=await start('A',restored)
    front.route(rollback)
    await verify([1,1])
    const first=await post('/',{intent:'save',slug:picks[0]},{cookie:pending})
    assert.equal(first.status,303)
    assert.equal(first.headers['set-cookie'],undefined)
    const change=await post('/account',{operation:'on-restored',revision:1,expectedOwner:owner(0)},{cookie:cookie(0),accept:nav})
    assert.equal(change.status,200)
    await verify([2,1])
    const fresh=await start('B',restored)
    front.route(fresh)
    await drain(rollback)
    await verify([2,1])
    const shelf=await front.send('/saved',{headers:{accept:nav,cookie:pending}})
    assert.equal(shelf.status,200)
    assert.deepEqual(JSON.parse(shelf.body).data.initial,[picks[0]])
    front.route()
    await drain(fresh)
    assert.deepEqual(rows(store),original)
    const firstSaves=read(restored.shop,db=>{
      assert.equal(db.prepare('SELECT count(*) AS n FROM pending_shelves').get().n,0)
      return db.prepare('SELECT count(*) AS n FROM first_saves').get().n
    })
    assert.equal(firstSaves,3)
    const actions=read(restored.ledger,db=>{
      const journal=db.prepare('SELECT operation FROM journal ORDER BY rowid').all()
      assert.deepEqual(journal.map(r=>r.operation),['record-0','record-1','on-restored'])
      return db.prepare('SELECT count(*) AS n FROM executions').get().n
    })
    assert.equal(actions,submitted)
    assert.equal(front.stats.posts,submitted)
    assert.equal(front.stats.forwardedPosts,submitted)
    assert.equal(front.stats.failed,0)
    assert.equal(front.stats.wrongEngine,0)
    assert.equal(front.stats.requests,front.stats.forwarded+1)
    return {engine,readinessRequests:servers.length,submitted,actions,recoveredSessions:2,firstSaves,recoveredPending:1,
      restoredRevisions:[1,1],resumedRevisions:[2,1],mismatchedManifestRejected:true,maintenance:503,proxy:front.stats}
  }finally{
    await front.close()
    try{await Promise.all(servers.map(server=>server.close()))}finally{store.close()}
  }
}
