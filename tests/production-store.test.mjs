import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { storage } from './production/store.mjs'

function area(t) {
  const home=mkdtempSync(join(tmpdir(),'vessel-store-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  return home
}

// Fail inside real disposable databases. No actual volume has to fill up.
for (const [part,match] of [
  ['ledger','CREATE TABLE members'], ['members','COMMIT'],
  ['markers','CREATE TABLE reached'], ['gate','CREATE TABLE lock']
]) test('store setup reports and releases a failed '+part+' step',t=>{
  const home=area(t)
  const problem=Object.assign(Error('synthetic private path'),{code:'ERR_SQLITE_ERROR',errcode:4874})
  const exec=DatabaseSync.prototype.exec
  const close=DatabaseSync.prototype.close
  const released=[]
  t.mock.method(DatabaseSync.prototype,'exec',function(sql){
    if(sql.includes(match))throw problem
    return exec.call(this,sql)
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    close.call(this)
    released.push(this)
  })
  assert.throws(()=>storage(home),error=>error===problem)
  assert.equal(new Set(released).size,3)
  assert.ok(released.every(connection=>!connection.isOpen))
  assert.deepEqual(readdirSync(home),[])
  const {step,sqlite,availableMiB}=problem.storeSetup
  assert.equal(step,part)
  assert.equal(sqlite,4874)
  assert.ok(Number.isSafeInteger(availableMiB)&&availableMiB>=0)
  assert.doesNotMatch(JSON.stringify(problem.storeSetup),/private|INSERT|sqlite\./)
})

test('store cleanup tolerates a closed handle and a repeated request',t=>{
  const home=area(t), store=storage(home,3)
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM members').get().n,3)
  store.markers.close()
  store.close()
  store.close()
  assert.ok([store.db,store.gate,store.markers].every(db=>!db.isOpen))
  assert.deepEqual(readdirSync(home),[])
})

test('a close failure still releases the other handles and permits cleanup',t=>{
  const home=area(t), store=storage(home)
  const failure=Error('simulated close failure')
  const close=t.mock.method(store.markers,'close',()=>{throw failure})
  assert.throws(()=>store.close(),error=>error===failure)
  assert.equal(store.markers.isOpen,true)
  assert.equal(store.db.isOpen,false)
  assert.equal(store.gate.isOpen,false)
  close.mock.restore()
  store.close()
  assert.deepEqual(readdirSync(home),[])
})

test('failure to annotate a database error cannot prevent cleanup',t=>{
  const home=area(t), original=Object.freeze(Error('setup failed'))
  t.mock.method(DatabaseSync.prototype,'exec',()=>{throw original})
  assert.throws(()=>storage(home),error=>error===original)
  assert.deepEqual(readdirSync(home),[])
})
