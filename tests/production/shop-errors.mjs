// Reproduce the third save on an existing shelf and the first promotion.
// Use a fresh store for every failure. Never replay an ambiguous operation.
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {parseArgs} from 'node:util'
import {nav,prepare,replica,storage} from './lab.mjs'
import {paced} from './measure.mjs'
import {certificate,proxy} from './proxy.mjs'
import {sessionKey} from './shelves.mjs'
import {verifyShopData} from './views.mjs'
import {workload} from './workload.mjs'

const {values:{from}}=parseArgs({options:{from:{type:'string'}}})
const secret='private-trigger-text'
const scalar=(sql,query,...args)=>sql.prepare(query).get(...args).n

async function drill(lab,tls,name,engine,phase,repeat){
  const store=storage(lab.home,16)
  const front=await proxy(tls,lab.assets)
  const original=console.error
  let server,shop
  try{
    server=await replica(lab.builds[name],engine,store,front.origin)
    front.route(server)
    // With 16 sessions, the first visitor saves at zero, removes at
    // request 256 and saves the same title again at request 512.
    const index=repeat?512:0
    let reject=false,token
    const client={...front,async send(path,options){
      if(reject){
        assert.equal(path,'/')
        assert.deepEqual(options.form,{slug:'after-rain',intent:'save'})
        token=options.headers.cookie
        if(phase==='limit')options.headers['x-trial-hold']='shelf-limit'
      }
      const response=await front.send(path,options)
      if(reject){
        assert.equal(response.status,500)
        assert.equal(response.headers['set-cookie'],undefined)
        assert.doesNotMatch(response.body,/private-trigger-text|SQLITE_|INSERT INTO |TRIAL_DB/)
      }
      return response
    }}
    const work=await workload(lab,client,store,16,160,4)
    for(let i=0;i<index;i++)await work.next()
    const before=work.verify()
    assert.equal(before.submitted,index/4)
    shop=new DatabaseSync(store.shop)
    const target=phase==='entry'?store.db:shop
    if(phase==='limit'){
      target.exec(`CREATE TABLE pressure(bytes BLOB) STRICT;
        CREATE TRIGGER refuse BEFORE INSERT ON picks BEGIN INSERT INTO pressure VALUES(zeroblob(262144)); END;`)
    }else{
      const table=phase==='entry'?'executions':'picks'
      target.exec(`CREATE TRIGGER refuse BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'${secret}'); END;`)
    }
    if(phase==='no-marker')store.markers.exec('DROP TABLE failures')
    let receipt,stopped
    console.error=(tag,line,...rest)=>{
      if(tag==='Unverified workload')receipt=JSON.parse(line)
      else if(tag==='Stopped arrivals')stopped=JSON.parse(line)
      else original(tag,line,...rest)
    }
    reject=true
    await assert.rejects(paced({rate:20,total:1,limit:1,send:work.next,reconcile:work.verify,inspect:work.inspect}),
      /Unexpected 500 on shopForm/)
    console.error=original
    assert.equal(stopped.unverified,1)
    assert.notEqual(stopped.reconciliation,'verified')
    assert.throws(work.verify)
    assert.equal(receipt.pending,1)
    assert.equal(receipt.verified,index)
    assert.equal(receipt.rows.length,1)
    assert.equal(receipt.omitted,0)
    assert.equal(receipt.forwarded,receipt.submitted)
    assert.equal(receipt.submitted,before.submitted+1)
    assert.doesNotMatch(JSON.stringify(receipt),/runout=|private-member-|intent-|private-trigger-text|[a-f0-9]{48}/)
    const row=receipt.rows[0]
    assert.equal(row.instance,server.instance)
    assert.equal(row.status,500)
    assert.equal(row.expected,303)
    assert.equal(row.mode,'shopForm')
    assert.equal(row.index,index)
    assert.equal(row.expectedBefore,repeat?2:0)
    assert.equal(row.changes,row.expectedBefore)
    assert.equal(row.saved,0)
    assert.equal(receipt.executions,before.submitted+Number(phase!=='entry'))
    assert.equal(receipt.shopEffects,before.shopEffects)
    if(phase==='no-marker')assert.equal(row.failure,undefined)
    else {
      assert.equal(row.failure?.stage,phase==='entry'?'entry':'shelf')
      assert.equal(row.failure.sqlite,phase==='limit'?13:1811)
    }
    const key=sessionKey(token)
    const shelf=()=>scalar(shop,'SELECT count(*) AS n FROM changes WHERE session=?',key)
    const first=()=>scalar(shop,'SELECT count(*) AS n FROM first_saves WHERE session=?',key)
    const pending=()=>scalar(shop,'SELECT count(*) AS n FROM pending_shelves WHERE id=?',key)
    assert.equal(first(),Number(repeat))
    assert.equal(pending(),Number(!repeat))
    assert.equal(shelf(),row.expectedBefore)
    if(phase==='limit')assert.equal(scalar(shop,'SELECT count(*) AS n FROM pressure'),0)
    target.exec('DROP TRIGGER refuse')
    const read=async expected=>{
      const view=await front.send('/saved',{headers:{accept:nav,cookie:token}})
      assert.equal(view.status,200)
      verifyShopData('saved',JSON.parse(view.body).data,expected)
    }
    await read([])
    // A distinct title proves that this was a new request. The refused
    // save must be absent before and after the healthy write.
    const answer=await front.send('/',{headers:{accept:'text/html',cookie:token},form:{slug:'blue-hour',intent:'save'}})
    assert.equal(answer.status,303)
    await read(['blue-hour'])
    assert.equal(shelf(),row.expectedBefore+1)
    assert.equal(first(),1)
    assert.equal(pending(),0)
    assert.equal(front.stats.forwardedPosts,receipt.submitted+1)
    assert.equal(scalar(store.db,'SELECT count(*) AS n FROM executions'),receipt.executions+1)
    assert.equal(scalar(shop,"SELECT count(*) AS n FROM picks WHERE session=? AND slug='after-rain'",key),0)
    for(const db of [store.db,shop])assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok')
    console.log('Checked rejected shelf write and recovery',lab.report.builds[name].version,server.instance,
      phase,index,JSON.stringify({executions:receipt.executions,shopEffects:receipt.shopEffects,row}))
  }finally{
    console.error=original
    shop?.close()
    try{await front.close()}finally{try{await server?.close()}finally{store.close()}}
  }
}

for(const name of from?['B','A']:['B']){
  const lab=prepare({from,names:[name],variant:false,traceShelves:true})
  try{
    const tls=certificate(lab.home)
    for(const engine of ['blood','standalone'])for(const repeat of [false,true])
      for(const phase of ['entry','shelf','limit','no-marker'])await drill(lab,tls,name,engine,phase,repeat)
  }finally{lab.cleanup()}
}
