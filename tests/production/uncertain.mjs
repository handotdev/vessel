// The client must still fail on an unverified status. Keep the store's
// independent verdict before the rehearsal deletes its disposable files.
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import { cookie, nav, owner, prepare, replica, storage } from './lab.mjs'
import { paced } from './measure.mjs'
import { certificate, proxy } from './proxy.mjs'
import { workload } from './workload.mjs'

const {values:{from}}=parseArgs({options:{from:{type:'string'}}})
const lab=prepare({from,variant:false})
async function run(tls,name,engine,scenario){
  const store=storage(lab.home,16)
  const front=await proxy(tls,lab.assets)
  const log=console.error,records={}
  let server
  try{
    server=await replica(lab.builds[name],engine,store,front.origin)
    front.route(server)
    const n=scenario==='denied'?5:scenario==='shop'?0:8
    const full=scenario==='full'
    const storageFailure=full||scenario==='storage'
    let intercept=false
    const proxyView={...front,async send(...args){
      if(intercept&&full)args[1].headers['x-trial-hold']='full'
      const reply=await front.send(...args)
      if(!intercept||scenario==='denied'||storageFailure)return reply
      // Only this test client sees a substituted response after commit.
      assert.equal(reply.status,n===0?303:200)
      return {...reply,status:503,headers:{...reply.headers,'retry-after':'1',
        'server-timing':'handler;dur=9.3, do-not-log;dur=1, load;desc="do-not-log"'}}
    }}
    const work=await workload(lab,proxyView,store,16,160,4)
    for(let i=0;i<n;i++)await work.next()
    intercept=true
    if(scenario==='denied')store.db.exec('BEGIN IMMEDIATE')
    // Reproduce a real rejection after the attempt, before COMMIT. Keep
    // the failing SQL and server's error text out of the result.
    if(full)store.db.exec(`CREATE TABLE pressure(bytes BLOB) STRICT;
      CREATE TRIGGER fill BEFORE INSERT ON journal
      WHEN new.operation='intent-8' BEGIN INSERT INTO pressure VALUES(zeroblob(262144)); END;`)
    else if(storageFailure)store.db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON journal
      WHEN new.operation='intent-8' BEGIN SELECT RAISE(ABORT,'do-not-log'); END;`)
    console.error=(label,line,...rest)=>{
      if(['Stopped arrivals','Unverified workload'].includes(label))records[label]=JSON.parse(line)
      else log(label,line,...rest)
    }
    await assert.rejects(paced({rate:20,total:1,limit:1,send:work.next,reconcile:work.verify,inspect:work.inspect}),
      storageFailure?/Unexpected 500 on enhancedForm/:/Unexpected 503 on (enhancedForm|shopForm|nativeForm)/)
    console.error=log
    const stopped=records['Stopped arrivals']
    assert.equal(stopped.unverified,1)
    assert.notEqual(stopped.reconciliation,'verified')
    const receipt=records['Unverified workload']
    assert.ok(receipt,'No store evidence for an unverified response')
    assert.doesNotMatch(JSON.stringify(receipt),/runout=|private-member-|t[0-9]+;|intent-|do-not-log|[a-f0-9]{48}/)
    assert.equal(receipt.pending,1)
    assert.equal(receipt.verified,n)
    assert.equal(receipt.forwarded,receipt.submitted)
    assert.equal(receipt.submitted,n===0?1:n===5?2:3)
    assert.equal(receipt.rows.length,1)
    const row=receipt.rows[0]
    assert.equal(row.index,n)
    assert.equal(row.status,storageFailure?500:503)
    assert.equal(row.instance,server.instance)
    if(storageFailure){
      assert.equal(row.retry,undefined)
      assert.deepEqual([row.executions,row.attempts,row.commits,row.current,row.expectedBefore],[1,1,0,0,0])
      assert.equal(row.failure?.stage,'write')
      assert.equal(row.failure?.sqlite & 255,full?13:19)
      assert.ok(Number.isSafeInteger(receipt.availableMiB)&&receipt.availableMiB>=0)
    }else{
      assert.equal(row.failure,undefined)
      assert.equal(row.retry,1)
      if(scenario!=='denied')assert.equal(row.handler,9.3)
    }
    if(scenario==='shop'){
      assert.equal(row.mode,'shopForm')
      assert.deepEqual([row.changes,row.expectedBefore,row.saved],[1,0,1])
    }else{
      assert.equal(row.mode,n===5?'nativeForm':'enhancedForm')
      assert.deepEqual([row.denied,row.executions,row.attempts,row.commits],scenario==='denied'?[1,0,0,0]:[0,1,1,storageFailure?0:1])
    }
    console.log('Confirmed rejected batch',scenario,JSON.stringify(receipt))
    assert.throws(work.verify)
    if(storageFailure){
      // Read before writing again. Use a different intent for the follow-up,
      // then check the original attempt still has no committed effect.
      const headers={accept:nav,cookie:cookie(n)}
      const before=await front.send('/account',{headers})
      assert.equal(before.status,200)
      assert.deepEqual(JSON.parse(before.body).data,{owner:owner(n),revision:0})
      const form={operation:'recovered',expectedOwner:owner(n),revision:'0'}
      const restored=await front.send('/account',{headers,form})
      assert.equal(restored.status,200)
      assert.deepEqual(JSON.parse(restored.body).data,{owner:owner(n),revision:1})
      const count=table=>store.db.prepare('SELECT count(*) AS n FROM '+table+' WHERE operation=?')
      assert.equal(count('attempts').get('intent-8').n,1)
      assert.equal(count('journal').get('intent-8').n,0)
      assert.equal(count('journal').get('recovered').n,1)
      assert.equal(store.db.prepare('PRAGMA quick_check').get().quick_check,'ok')
      if(full)assert.equal(store.db.prepare('SELECT count(*) AS n FROM pressure').get().n,0)
      assert.equal(front.stats.forwardedPosts,receipt.submitted+1)
      console.log('Recovered after',scenario,server.instance)
    }
  }finally{
    console.error=log
    if(store.db.isTransaction)store.db.exec('ROLLBACK')
    await front.close()
    try{await server?.close()}finally{store.close()}
  }
}

try{
  const tls=certificate(lab.home)
  for(const name of from?['B','A']:['B'])for(const engine of ['standalone','blood'])
    for(const scenario of ['full','storage','denied','committed','shop'])await run(tls,name,engine,scenario)
}finally{lab.cleanup()}
