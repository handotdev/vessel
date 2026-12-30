import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { sqliteFailure } from '../packages/blessjs/src/trace.mjs'

const failure = errcode => Object.assign(Error('PRIVATE_ERROR'),{code:'ERR_SQLITE_ERROR',errcode})

test('classify native SQLite errors without reading SQL, paths or messages', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE t(value INTEGER UNIQUE); INSERT INTO t VALUES(1)')
    for (const [sql,label] of [
      ['INSERT INTO t VALUES(1)','SQLITE_CONSTRAINT'],
      ['PRAGMA max_page_count=3; INSERT INTO t VALUES(zeroblob(1048576))','SQLITE_FULL'],
      ['PRAGMA query_only=ON; INSERT INTO t VALUES(2)','SQLITE_READONLY']
    ]) assert.throws(() => db.exec(sql), error => sqliteFailure(error) === label)
  } finally { db.close() }
})

test('retain useful shared-memory and write failure names, group other extended codes', () => {
  for (const [code,name] of [
    [5,'BUSY'],[517,'BUSY'],[262,'LOCKED'],[8,'READONLY'],[10,'IOERR'],[11,'CORRUPT'],
    [13,'FULL'],[14,'CANTOPEN'],[19,'CONSTRAINT'],[26,'NOTADB'],[266,'IOERR_READ'],
    [522,'IOERR_SHORT_READ'],[778,'IOERR_WRITE'],[1034,'IOERR_FSYNC'],[1546,'IOERR_TRUNCATE'],
    [4618,'IOERR_SHMOPEN'],[4874,'IOERR_SHMSIZE'],[5130,'IOERR_SHMLOCK'],[5386,'IOERR_SHMMAP'],
    [6154,'IOERR']
  ]) assert.equal(sqliteFailure(failure(code)), 'SQLITE_' + name)
})

test('diagnostics ignore unrecognized throws without invoking application code', () => {
  let calls = 0
  const trap = () => { calls++; throw Error('PRIVATE_GETTER') }
  const proxy = new Proxy(failure(4874),{get:trap,getPrototypeOf:trap,getOwnPropertyDescriptor:trap})
  const revoked = Proxy.revocable(Error(),{})
  revoked.revoke()
  const inherited = Object.setPrototypeOf(Error(),failure(4874))
  for (const value of [
    undefined, null, 'SQLITE_FULL', 4874, Symbol(), proxy, revoked.proxy, inherited,
    {code:'ERR_SQLITE_ERROR',errcode:4874}, Object.assign(failure(13),{code:'PRIVATE_CODE'}),
    failure('13'),failure(13n),failure(-243),failure(65549),failure(1.25),failure(0),failure(1),
    failure({valueOf:trap}),Object.defineProperty(failure(13),'code',{get:trap}),
    Object.defineProperty(failure(13),'errcode',{get:trap})
  ]) assert.equal(sqliteFailure(value), undefined)
  const problem = failure(4874)
  for (const key of ['message','errstr','name','cause','toJSON'])
    Object.defineProperty(problem,key,{get:trap})
  assert.equal(sqliteFailure(problem), 'SQLITE_IOERR_SHMSIZE')
  assert.equal(calls,0)
})
