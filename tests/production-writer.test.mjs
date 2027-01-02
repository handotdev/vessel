import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { enableWal, write } from '../examples/shop-actions/writer.server.ts'

function fixture(t,wal=true){
  const home=mkdtempSync(join(tmpdir(),'writer-'))
  const file=join(home,'store.sqlite')
  const db=new DatabaseSync(file,{timeout:2})
  const other=new DatabaseSync(file,{timeout:2})
  t.after(()=>{
    for(const connection of [db,other])if(connection.isOpen)connection.close()
    rmSync(home,{recursive:true,force:true})
  })
  db.exec(wal?'PRAGMA journal_mode=WAL':'PRAGMA journal_mode=DELETE')
  db.exec('CREATE TABLE changes(id INTEGER PRIMARY KEY) STRICT')
  const values=()=>other.prepare('SELECT id FROM changes ORDER BY rowid').all().map(row=>row.id)
  return {db,other,values}
}

test('cold replicas only retry the WAL transition, bound the wait and recover',async t=>{
  const {db:opener,other:owner}=fixture(t,false)
  owner.exec('BEGIN IMMEDIATE')
  const attempts=[],exec=opener.exec.bind(opener)
  opener.exec=statement=>{attempts.push(statement);exec(statement)}
  await assert.rejects(enableWal(opener,performance.now()+45),e=>
    e.status===503&&e.headers.get('retry-after')==='1'&&e.headers.get('cache-control')==='private, no-store')
  assert.ok(attempts.length>=1)
  const ready=enableWal(opener)
  owner.exec('ROLLBACK')
  await ready
  assert.deepEqual([...new Set(attempts)],['PRAGMA journal_mode = WAL','PRAGMA busy_timeout = 0','PRAGMA busy_timeout = 2'])
  assert.equal(opener.prepare('PRAGMA busy_timeout').get().timeout,2)
  assert.equal(opener.prepare('PRAGMA journal_mode').get().journal_mode,'wal')
})

// Node exposes the extended result code when two fresh replicas race to
// recover a WAL. Reproduce the error independently of OS scheduling.
for(const errcode of [261,517,773]){
  test('extended SQLite busy '+errcode+' only retries WAL setup and writer admission',async t=>{
    const {db,values}=fixture(t,false)
    const exec=db.exec.bind(db)
    const attempts=new Map([['PRAGMA journal_mode = WAL',0],['BEGIN IMMEDIATE',0]])
    db.exec=statement=>{
      if(attempts.has(statement)){
        const seen=attempts.get(statement)
        attempts.set(statement,seen+1)
        if(!seen)throw Object.assign(Error('database is locked'),{code:'ERR_SQLITE_ERROR',errcode})
      }
      exec(statement)
    }
    await enableWal(db)
    assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout,2)
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode,'wal')
    let calls=0
    await write(db,new AbortController().signal,()=>{
      calls++
      db.exec('INSERT INTO changes VALUES (1)')
    })
    assert.deepEqual([...attempts.values()],[2,2])
    assert.equal(calls,1)
    assert.deepEqual(values(),[1])
  })
}

test('journal setup cannot retry a transaction or a storage fault',async t=>{
  const {db,other}=fixture(t)
  db.exec('BEGIN IMMEDIATE')
  for(const [connection,code] of [[db,5],[db,261],[other,10],[other,266],[other,6],[other,'261'],[other,5.5],[other,-251]]){
    let calls=0
    const failure=Object.assign(Error('stop'),{code:'ERR_SQLITE_ERROR',errcode:code})
    connection.exec=()=>{calls++;throw failure}
    await assert.rejects(enableWal(connection),e=>e===failure)
    assert.equal(calls,1)
  }
})

test('a cancelled contender never starts a transaction after the writer releases',async t=>{
  const {db,other,values}=fixture(t)
  const abort=new AbortController()
  const save=(id,signal=new AbortController().signal)=>write(db,signal,()=>{
    assert.ok(db.isTransaction)
    db.prepare('INSERT INTO changes VALUES (?)').run(id)
  })
  other.exec('BEGIN IMMEDIATE')
  const one=save(1),second=save(2,abort.signal),third=save(3)
  assert.equal(db.isTransaction,false)
  assert.deepEqual(values(),[])
  abort.abort()
  other.exec('ROLLBACK')
  await Promise.all([one,assert.rejects(second,{name:'AbortError'}),third])
  assert.deepEqual(values(),[1,3])
  assert.equal(db.isTransaction,false)
})

test('a queued writer can expire or disconnect while its predecessor still waits for SQLite',async t=>{
  const {db,other,values}=fixture(t)
  const signal=new AbortController().signal
  const cancelled=new AbortController(),reason=new Error('visitor left')
  const received=[],entered=[]
  function save(id,request=signal,until){
    return write(db,request,()=>{
      entered.push(id)
      db.prepare('INSERT INTO changes VALUES (?)').run(id)
    },until)
  }
  other.exec('BEGIN IMMEDIATE')
  const first=save(1)
  const expired=save(2,signal,performance.now()+30)
  const left=save(3,cancelled.signal)
  const last=save(4)
  const failures=Promise.all([
    assert.rejects(left,e=>e===reason).then(()=>received.push('cancelled')),
    assert.rejects(expired,e=>e.status===503&&e.headers.get('Retry-After')==='1').then(()=>received.push('expired'))
  ])
  cancelled.abort(reason)
  let before
  try{
    await new Promise(done=>setTimeout(done,100))
    before={received:[...received],entered:[...entered],values:values()}
  }finally{
    other.exec('ROLLBACK')
    await Promise.all([first,last,failures])
  }
  assert.deepEqual(before,{received:['cancelled','expired'],entered:[],values:[]})
  assert.deepEqual(entered,[1,4])
  assert.deepEqual(values(),[1,4])
  assert.equal(db.isTransaction,false)
})

test('a cancelled queue head hands the lock to the next visitor without reordering survivors',async t=>{
  const {db,other,values}=fixture(t)
  const cancel=new AbortController(),signal=new AbortController().signal
  const entered=[]
  function save(id,request=signal){
    return write(db,request,()=>{
      entered.push(id)
      db.prepare('INSERT INTO changes VALUES (?)').run(id)
    })
  }
  other.exec('BEGIN IMMEDIATE')
  const first=save(1,cancel.signal)
  const rest=Array.from({length:8},(_,i)=>save(i+2))
  const aborted=assert.rejects(first,{name:'AbortError'})
  cancel.abort()
  other.exec('ROLLBACK')
  await Promise.all([aborted,...rest])
  assert.deepEqual(entered,[2,3,4,5,6,7,8,9])
  assert.deepEqual(values(),entered)
  await save(10)
  assert.deepEqual(values(),[2,3,4,5,6,7,8,9,10])
})

test('a failing promoted writer rolls back and hands off exactly once',async t=>{
  const {db,other,values}=fixture(t)
  const signal=new AbortController().signal
  const seen=[],error=new Error('reject second change')
  const save=id=>write(db,signal,()=>{
    seen.push(id)
    db.prepare('INSERT INTO changes VALUES (?)').run(id)
    if(id===2)throw error
  })
  other.exec('BEGIN IMMEDIATE')
  const first=save(1),second=assert.rejects(save(2),e=>e===error),last=save(3)
  other.exec('ROLLBACK')
  await Promise.all([first,second,last])
  assert.deepEqual(seen,[1,2,3])
  assert.deepEqual(values(),[1,3])
  assert.equal(db.isTransaction,false)
})

for(const errcode of [5,261])test('busy '+errcode+' inside an action or at commit cannot replay the callback',async t=>{
  const {db,values}=fixture(t)
  const signal=new AbortController().signal
  let calls=0
  const busy=Object.assign(Error('busy'),{code:'ERR_SQLITE_ERROR',errcode})
  await assert.rejects(write(db,signal,()=>{
    calls++
    db.exec('INSERT INTO changes VALUES (1)')
    throw busy
  }),e=>e===busy)
  assert.deepEqual(values(),[])
  assert.equal(db.isTransaction,false)
  const exec=db.exec.bind(db)
  db.exec=statement=>{
    exec(statement)
    // The caller lost the result after a durable commit.
    if(statement==='COMMIT')throw busy
  }
  await assert.rejects(write(db,signal,()=>{
    calls++
    db.exec('INSERT INTO changes VALUES (2)')
  }),e=>e===busy)
  assert.equal(calls,2)
  assert.deepEqual(values(),[2])
  assert.equal(db.isTransaction,false)
})

test('a declined writer yields to another read without entering application code',async t=>{
  const {db,other,values}=fixture(t)
  const signal=new AbortController().signal
  let calls=0,attempts=0
  db.tryBeginImmediate=()=>{
    if(++attempts===1)return false
    db.exec('BEGIN IMMEDIATE')
    return true
  }
  const pending=write(db,signal,()=>{
    calls++
    assert.equal(db.isTransaction,true)
    db.exec('INSERT INTO changes VALUES (1)')
  })
  assert.equal(db.isTransaction,false)
  assert.deepEqual([calls,attempts,values()],[0,1,[]])
  assert.equal(other.isTransaction,false)
  await pending
  assert.deepEqual([calls,attempts,values()],[1,2,[1]])
})

test('only a declined admission can be retried, never a fault or an aborted request',async t=>{
  const {db,values}=fixture(t)
  const signal=new AbortController().signal
  const fault=Object.assign(Error('I/O failure'),{code:'ERR_SQLITE_ERROR',errcode:10})
  const unexpected=()=>assert.fail('entered writer after failed admission')
  let attempts=0
  db.tryBeginImmediate=()=>{attempts++;throw fault}
  await assert.rejects(write(db,signal,unexpected),error=>error===fault)
  assert.equal(attempts,1)
  db.tryBeginImmediate=()=>{attempts++;return false}
  const abort=new AbortController()
  const pending=write(db,abort.signal,unexpected)
  abort.abort()
  await assert.rejects(pending,{name:'AbortError'})
  assert.equal(attempts,2)
  assert.deepEqual(values(),[])
})

test('an expired budget and a failed rollback leave no changes for another visitor',async t=>{
  const {db,values}=fixture(t)
  const signal=new AbortController().signal
  await assert.rejects(write(db,signal,()=>assert.fail('expired'),0),e=>e.status===503)
  const exec=db.exec.bind(db)
  db.exec=statement=>{
    if(statement==='ROLLBACK')throw Error('rollback failed')
    exec(statement)
  }
  await assert.rejects(write(db,signal,()=>{
    exec('INSERT INTO changes VALUES (1)')
    throw Error('failed change')
  }),/failed change/)
  assert.equal(db.isOpen,false)
  assert.deepEqual(values(),[])
})
