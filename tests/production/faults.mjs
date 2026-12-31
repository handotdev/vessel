import assert from 'node:assert/strict'
import { once } from 'node:events'
import { constants } from 'node:http2'
import { setTimeout as wait } from 'node:timers/promises'
import { eventually } from '../support.mjs'
import { cookie, nav, owner, replica, storage } from './lab.mjs'
import { proxy } from './proxy.mjs'

const headers={cookie:cookie(0),accept:nav}
const count=(db,table,id)=>db.prepare('SELECT count(*) AS n FROM '+table+' WHERE operation=?').get(id).n

async function read(front,revision,index=0) {
  const res=await front.send('/account',{headers:{...headers,cookie:cookie(index)}})
  assert.equal(res.status,200)
  assert.match(res.headers['cache-control'],/private, no-store/)
  assert.deepEqual(JSON.parse(res.body).data,{owner:owner(index),revision})
}

// Drive genuine application work. A request is uncertain if the client
// lacks a success, even if SQLite has already made its effect durable.
export async function faults(lab,tls,engine) {
  const front=await proxy(tls,lab.assets)
  const store=storage(lab.home)
  const {db,gate,markers}=store
  const active=[]
  const spawn=async name=>{
    const server=await replica(lab.builds[name],engine,store,front.origin,{metrics:true,generation:active.length+1})
    active.push(server)
    return server
  }
  const results={engine,barriers:[],clientPosts:0,recoveryChecks:[]}
  const post=(id,revision,settings={})=>{
    results.clientPosts++
    return front.send('/account',{form:{operation:id,revision,expectedOwner:owner(0)},headers:{...headers,...settings}})
  }
  try {
    const survivor=await spawn('A')
    let primary=await spawn('B')
    front.route(primary)
    await read(front,0)
    assert.equal((await post('first',0)).status,200)
    front.route(survivor)
    await read(front,1)
    await read(front,0,1)
    assert.equal((await post('first',0)).status,200)
    assert.equal((await post('first',1)).status,422)
    assert.equal((await post('stale',0)).status,422)
    assert.equal((await post('invalid','bad')).status,422)
    assert.equal(count(db,'attempts','first'),3)
    assert.equal(count(db,'journal','first'),1)
    assert.equal(count(db,'journal','stale'),0)
    assert.equal((await post('foreign',1,{origin:'https://other.example'})).status,403)
    assert.equal(count(db,'executions','foreign'),0)
    assert.equal(count(db,'attempts','foreign'),0)
    let revision=1
    for(const phase of ['before','after','drain']) {
      const committed=phase==='after'
      const id='operation-'+phase
      front.route(primary)
      gate.exec('BEGIN IMMEDIATE')
      const start=performance.now()
      const pending=post(id,revision,{'x-trial-hold':committed?'after':'before'})
      const marker=markers.prepare('SELECT phase FROM reached WHERE operation=?')
      try {
        await eventually(()=>marker.get(id),1200)
        assert.equal(marker.get(id).phase,committed?'after':'before')
        assert.equal(count(db,'attempts',id),1)
        assert.equal(count(db,'journal',id),Number(committed))
        front.route(survivor)
        await read(front,revision+Number(committed))
        assert.ok(performance.now()-start<1250,'Missed the active gate')
        if(phase==='drain'){
          const closing=primary.close()
          await wait(60)
          gate.exec('ROLLBACK')
          await closing
        } else {
          await primary.kill()
          gate.exec('ROLLBACK')
        }
      } finally {
        if(gate.isTransaction)gate.exec('ROLLBACK')
      }
      const reply=await pending
      const durable=phase!=='before'
      if(phase==='drain')assert.equal(reply.status,200,'The draining server must acknowledge the write')
      else assert.equal(reply.status,502,'The killed writer cannot have acknowledged the write')
      const stoppedAt=performance.now()
      assert.equal(count(db,'journal',id),Number(durable))
      await read(front,revision+Number(durable))
      if(!durable){
        // Only the application can retry an operation it has reconciled as
        // absent. Use the same durable intent and check the revision.
        assert.equal((await post(id,revision)).status,200)
      }
      revision++
      assert.equal(count(db,'journal',id),1)
      assert.equal(count(db,'executions',id),durable?1:2)
      assert.equal(count(db,'attempts',id),durable?1:2)
      await read(front,revision)
      await read(front,0,1)
      if(phase==='drain' || engine==='standalone')primary=await spawn('B')
      else await eventually(async()=>{
        const check=await primary.get('/health').catch(()=>null)
        results.recoveryChecks.push(check?.status??'incomplete')
        if(!check)return false
        if(check.status!==200){await check.text();return false}
        assert.equal(check.headers.get('x-bless-engine'),engine)
        return (await check.json()).instance===primary.instance
      },6000)
      front.route(primary)
      await read(front,revision)
      results.barriers.push({phase,status:reply.status,durable,revision,
        elapsedMs:performance.now()-start,recoveryMs:performance.now()-stoppedAt})
    }
    // Simulate a storage refusal without corrupting a file. A failed action
    // must roll back its update, and a subsequent healthy action must work.
    db.exec("CREATE TRIGGER offline BEFORE INSERT ON journal BEGIN SELECT RAISE(ABORT,'TRIAL_DISK_UNAVAILABLE'); END")
    const failure=await post('storage',revision)
    assert.equal(failure.status,500)
    assert.doesNotMatch(failure.body,/TRIAL_DISK_UNAVAILABLE|INSERT INTO|sqlite/i)
    db.exec('DROP TRIGGER offline')
    await read(front,revision)
    assert.equal(count(db,'journal','storage'),0)
    assert.equal((await post('storage',revision)).status,200)
    await read(front,++revision)
    const pulse=front.start('/pulse')
    assert.equal((await once(pulse,'response'))[0][':status'],200)
    assert.equal((await once(pulse,'data'))[0].toString(),'ready\n')
    pulse.close(constants.NGHTTP2_CANCEL)
    await eventually(()=>primary.logs().includes('trial cancellation observed'),5000)
    await read(front,revision)
    // Complete reads after reconnect, expiry and logout must use current data.
    db.prepare('UPDATE members SET expires=0 WHERE token=?').run('t1')
    assert.equal((await front.send('/account',{headers:{...headers,cookie:cookie(1)}})).status,401)
    results.clientPosts++
    const logout=await front.send('/account',{headers,form:{intent:'logout',expectedOwner:owner(0)}})
    assert.equal(logout.status,303)
    assert.match(logout.headers['set-cookie'][0],/Max-Age=0/)
    front.route(survivor)
    assert.equal((await front.send('/account',{headers})).status,401)
    assert.equal((await post('expired',revision)).status,401)
    assert.equal(count(db,'attempts','expired'),0)
    assert.equal(front.stats.posts,results.clientPosts)
    assert.equal(front.stats.forwardedPosts,results.clientPosts)
    results.executions=db.prepare('SELECT count(*) AS n FROM executions').get().n
    assert.equal(results.executions,results.clientPosts-1) // Foreign origin rejected before dispatch.
    results.attempts=db.prepare('SELECT count(*) AS n FROM attempts').get().n
    results.effects=db.prepare('SELECT count(*) AS n FROM journal').get().n
    assert.equal(results.effects,revision)
    assert.equal(results.attempts,10)
    assert.deepEqual(db.prepare('SELECT owner,operation,revision FROM journal ORDER BY revision').all().map(row=>({...row})),
      ['first','operation-before','operation-after','operation-drain','storage'].map((operation,i)=>
        ({owner:owner(0),operation,revision:i+1})))
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.equal(front.stats.wrongEngine,0)
    assert.equal(front.stats.failed,engine==='standalone'?2:0)
    assert.equal(front.stats.incomplete,1,'Only the cancelled stream should be incomplete')
    assert.equal(front.stats.completed+front.stats.incomplete,front.stats.requests)
    assert.equal(front.stats.statuses[502],2)
    assert.equal(front.stats.statuses[500],1)
    assert.equal(front.stats.statuses[422],3)
    return {...results,readinessRequests:active.length,cancelled:1,ambiguous:2,reconciledCommitted:1,proxy:front.stats}
  } finally {
    await front.close()
    try { await Promise.all(active.map(s=>s.close())) }
    finally { store.close() }
  }
}
