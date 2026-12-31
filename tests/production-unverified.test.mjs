import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import {releases} from '../examples/shop/lib/seed.server.ts'
import {storage} from './production/store.mjs'
import {workload} from './production/workload.mjs'

// Exercise the real error inspector on SQLite without filling the filesystem.
// The synthetic proxy can lose the response before or after a change.
const records=releases.map(({slug,title,artist,genre,year,price,tracks})=>({
  slug,title,artist,genre,year,price,format:tracks.length===4?'12″ EP':'LP'
}))
const key='a'.repeat(48)
const headers={'x-bless-engine':'blood','cache-control':'private, no-store','content-type':'application/json'}
const cookie='='+key+'; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000; Secure'

async function stopped(t,scenario){
  const home=mkdtempSync(join(tmpdir(),'vessel-inspect-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const store=storage(home,1)
  const shop=new DatabaseSync(store.shop)
  t.after(()=>{shop.close();store.close()})
  shop.exec('CREATE TABLE pending_shelves(id TEXT);CREATE TABLE sessions(id TEXT);'+
    'CREATE TABLE first_saves(session TEXT,slug TEXT);CREATE TABLE picks(session TEXT,slug TEXT)')
  shop.prepare('INSERT INTO pending_shelves VALUES (?)').run(key)
  const lab={builds:{A:{name:'A',id:'fixture'}},assets:new Map([['/chunk.js',{bytes:Buffer.of(1)}]]),traceShelves:true}
  const front={stats:{forwardedPosts:0},async send(path,{form,headers:request}){
    const reply={status:200,instance:'A-blood',headers,body:''}
    if(form){
      front.stats.forwardedPosts++
      const account=path==='/account'
      store.db.prepare('INSERT INTO executions VALUES (?)').run(form.operation??form.intent)
      if(account){
        assert.equal(scenario,'signals')
        store.db.prepare('INSERT INTO attempts VALUES (?,?,0)').run('private-member-0',form.operation)
        store.markers.close()
      }else{
        assert.equal(path,'/')
        if(['saved','extra','signals','ledger','wrong-pick','wrong-log','damaged-log'].includes(scenario))
          shop.prepare('INSERT INTO picks VALUES (?,?)').run(key,form.slug)
        if(scenario==='signals')return {...reply,status:303,headers:{...headers,location:'/'}}
        if(scenario==='extra')shop.exec('DELETE FROM picks')
        if(scenario==='wrong-pick')shop.exec("UPDATE picks SET slug='private-wrong-record'")
        if(scenario==='wrong-log')shop.exec("UPDATE changes SET saved=0")
        if(scenario==='damaged-log')shop.exec('DROP TABLE changes')
        if(scenario==='unreadable')store.shop=join(home,'missing-private-shop')
        if(scenario==='ledger')store.db.close()
      }
      return {...reply,status:500,body:'private-record-data'}
    }
    const body=data=>JSON.stringify({build:'fixture',data})
    if(!request.cookie)return {...reply,headers:{...headers,'set-cookie':[
      'runout'+cookie,'runout_tab_'+key.slice(0,24)+cookie]},
      body:body({records,initial:[],query:'',genre:'',testing:false})}
    if(path==='/account')return {...reply,body:body({owner:'private-member-0',revision:0})}
    assert.equal(path,'/saved')
    return {...reply,body:body({records,initial:['after-rain']})}
  }}
  const work=await workload(lab,front,store,1,320,1)
  if(scenario==='signals')for(let i=0;i<3;i++)await work.next()
  await assert.rejects(work.next(),/Unexpected 500/)
  assert.throws(work.verify)
  const receipt=JSON.parse(JSON.stringify(work.inspect()))
  assert.equal(receipt.pending,1)
  assert.equal(receipt.forwarded,front.stats.forwardedPosts)
  assert.equal(receipt.forwarded,scenario==='signals'?2:1)
  assert.equal(receipt.rows[0].status,500)
  assert.doesNotMatch(JSON.stringify(receipt),/private|runout|[a-f0-9]{48}|intent-|after-rain|SQLITE|\.sqlite/)
  assert.throws(work.verify)
  return receipt
}

for(const [scenario,expected] of [['before','unchanged'],['saved','applied'],['extra','inconsistent']]){
  test('an unverified shelf response records '+expected+' effects',async t=>{
    const receipt=await stopped(t,scenario)
    assert.equal(receipt.rows[0].shelfState,expected)
    assert.equal(receipt.executions,1)
    assert.equal(receipt.journal,0)
    assert.equal(receipt.shopEffects,['before','saved','extra'].indexOf(scenario))
    assert.equal(receipt.readErrors,undefined)
  })
}

for(const scenario of ['wrong-pick','wrong-log']){
  test('a single change with the wrong state fails reconciliation for '+scenario,async t=>{
    const receipt=await stopped(t,scenario)
    assert.equal(receipt.shopEffects,1)
    assert.equal(receipt.rows[0].shelfState,'inconsistent')
  })
}
test('a missing change log cannot turn an unknown state into zero changes',async t=>{
  const r=await stopped(t,'damaged-log')
  assert.equal(r.executions,1)
  assert.equal(r.readErrors.shop,1)
  assert.equal(r.shopEffects,undefined)
  assert.equal(r.rows[0].changes,undefined)
  assert.equal(r.rows[0].shelfState,undefined)
})
test('an inaccessible shop cannot hide the action count or the failing request',async t=>{
  const r=await stopped(t,'unreadable')
  assert.equal(r.executions,1)
  assert.equal(r.journal,0)
  assert.equal(r.shopEffects,undefined)
  assert.equal(r.rows[0].shelfState,undefined)
  assert.equal(r.readErrors.shop&255,14)
})
test('an unavailable action log cannot hide an applied shop change',async t=>{
  const r=await stopped(t,'ledger')
  assert.equal(r.executions,undefined)
  assert.equal(r.readErrors.ledger,null)
  assert.equal(r.shopEffects,1)
  assert.equal(r.rows[0].shelfState,'applied')
})
test('an unavailable diagnostic store preserves confirmed writes and the account receipt',async t=>{
  const r=await stopped(t,'signals')
  assert.equal(r.readErrors.signals,null)
  assert.equal(r.executions,2)
  assert.equal(r.shopEffects,1)
  assert.equal(r.journal,0)
  const [row]=r.rows
  assert.equal(row.denied,undefined)
  assert.deepEqual([row.index,row.attempts,row.commits,row.executions,row.current],[3,1,0,1,0])
})
