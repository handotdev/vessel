import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import {shelfHistory} from './production/repeat-saves.mjs'

const ids=new Map([['a',0],['b',1]])

function sample(t){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`
    CREATE TABLE sessions(id TEXT PRIMARY KEY);
    CREATE TABLE pending_shelves(id TEXT PRIMARY KEY);
    CREATE TABLE changes(session TEXT, slug TEXT, saved INTEGER);
    CREATE TABLE first_saves(session TEXT PRIMARY KEY, slug TEXT);
    CREATE TABLE picks(session TEXT, slug TEXT);
    INSERT INTO sessions VALUES('a'),('b');
    INSERT INTO first_saves VALUES ('a','after-rain'), ('b','blue-hour');
    INSERT INTO changes SELECT *,1 FROM first_saves;
    INSERT INTO changes SELECT *,0 FROM first_saves;
    INSERT INTO changes SELECT *,1 FROM first_saves;
    INSERT INTO picks SELECT * FROM first_saves;
  `)
  return db
}
test('the repeat-save observer checks each visit and each shelf',t=>{
  const db=sample(t)
  assert.deepEqual(shelfHistory(db,ids,3),{observed:6,invalid:0,mismatch:0,active:2,reserved:0,first:2,picks:2})
  db.exec("INSERT INTO changes SELECT *,0 FROM first_saves; DELETE FROM picks")
  assert.deepEqual(shelfHistory(db,ids,4),{observed:8,invalid:0,mismatch:0,active:2,reserved:0,first:2,picks:0})
})

for(const [scenario,change] of [
  ['a removal preceding the first save',"UPDATE changes SET saved=1-saved WHERE rowid IN (1,3)"],
  ['a different record during the removal',"UPDATE changes SET slug='blue-hour' WHERE rowid=3"],
  ['the third save on a different shelf',"UPDATE changes SET session='b',slug='blue-hour' WHERE rowid=5"],
  ['a replaced reservation',"INSERT INTO pending_shelves VALUES('unknown')"],
  ['an unrelated session',"UPDATE sessions SET id='unknown' WHERE id='a'"],
  ['a first save for the wrong record',"UPDATE first_saves SET slug='blue-hour' WHERE session='a'"],
  ['a different pick on the correct shelf',"UPDATE picks SET slug='after-rain' WHERE session='b'"],
  ['a duplicated pick at the expense of another visitor',"UPDATE picks SET session='a',slug='after-rain' WHERE session='b'"],
  ['an extra removal and save with no net effect',"INSERT INTO changes VALUES('b','blue-hour',0),('b','blue-hour',1)"]
]){
  test('repeat-save observer catches '+scenario,t=>{
    const db=sample(t)
    db.exec(change)
    const observed=shelfHistory(db,ids,3)
    assert.ok(observed.invalid+observed.mismatch>0)
  })
}
