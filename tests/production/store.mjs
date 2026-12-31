import { mkdtempSync, rmSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const owner = index => 'private-member-'+index

// A separate audit database persists the marker even when a killed process
// rolls back the write to the ledger. The third file is only a lock.
export function storage(home, users=2) {
  const folder=mkdtempSync(join(home,'store-'))
  const shop=join(folder,'shop.sqlite'), ledger=join(folder,'ledger.sqlite')
  const gateFile=join(folder,'gate.sqlite'), markersFile=join(folder,'markers.sqlite')
  let db, gate, markers, step='open', closed=false
  function close(){
    if(closed)return
    let failure
    for(const connection of [markers,gate,db]){
      try{if(connection?.isOpen)connection.close()}
      catch(error){failure??=error}
    }
    if(failure)throw failure
    rmSync(folder,{recursive:true,force:true})
    closed=true
  }
  try{
    db=new DatabaseSync(ledger,{timeout:1500})
    gate=new DatabaseSync(gateFile)
    markers=new DatabaseSync(markersFile,{timeout:1500})
    step='ledger'
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE members(owner TEXT PRIMARY KEY, token TEXT UNIQUE, revision INTEGER, expires INTEGER) STRICT;
      CREATE TABLE executions(operation TEXT) STRICT;
      CREATE TABLE attempts(owner TEXT, operation TEXT, expected INTEGER) STRICT;
      CREATE TABLE journal(owner TEXT, operation TEXT, revision INTEGER,
        PRIMARY KEY(owner,operation), UNIQUE(owner,revision)) STRICT;
      BEGIN IMMEDIATE`)
    step='members'
    const add=db.prepare('INSERT INTO members VALUES (?,?,0,unixepoch()+86400)')
    for(let i=0;i<users;i++)add.run(owner(i),'t'+i)
    db.exec('COMMIT')
    step='markers'
    markers.exec('PRAGMA journal_mode=WAL; CREATE TABLE reached(operation TEXT PRIMARY KEY, phase TEXT); CREATE TABLE denied(operation TEXT) STRICT')
    markers.exec('CREATE TABLE failures(sequence INTEGER, stage TEXT, sqlite INTEGER) STRICT')
    step='gate'
    gate.exec('CREATE TABLE lock (id INTEGER)')
    const env={BLESS_SHOP_DB:shop,VESSEL_SHOP_DB:shop,TRIAL_DB:ledger,TRIAL_MARKERS:markersFile,TRIAL_GATE:gateFile}
    return {folder,shop,ledger,env,db,markers,gate,close}
  }catch(error){
    // A failed setup never returns the usual cleanup handle. Preserve the
    // actual SQLite error and record available space before closing the WAL.
    const details={step}
    if(Number.isSafeInteger(error?.errcode))details.sqlite=error.errcode
    try{
      const {bavail,bsize}=statfsSync(folder)
      details.availableMiB=Math.floor(bavail*bsize/(1024*1024))
    }catch{}
    try{error.storeSetup=details}catch{}
    try{close()}catch(cleanup){
      throw new AggregateError([error,cleanup],'Store setup and cleanup failed',{cause:error})
    }
    throw error
  }
}

// Use the same store assertions in the browser walk whether they run
// here or in the isolated Linux namespace. Never copy an open WAL.
export function observeStore({db,shop},checkpoint){
  if(checkpoint==='shelf'){
    const source=new DatabaseSync(shop,{readOnly:true})
    try{
      return {count:source.prepare('SELECT count(*) AS n FROM sessions').get().n,
        first:source.prepare('SELECT session,slug FROM first_saves ORDER BY rowid').all().map(row=>[row.session,row.slug]),
        picks:source.prepare('SELECT session,slug FROM picks').all().map(row=>[row.session,row.slug]),
        integrity:source.prepare('PRAGMA integrity_check').get().integrity_check}
    }finally{source.close()}
  }
  const count=sql=>db.prepare('SELECT count(*) AS n FROM '+sql).get().n
  if(checkpoint==='attempts')return [
    count("attempts WHERE operation='revision-0'"),
    count("attempts WHERE operation='alternate-0'"),
    count("journal WHERE operation='revision-0'")
  ]
  if(checkpoint==='expire')return db.prepare("UPDATE members SET expires=0 WHERE token='t1'").run().changes
  if(checkpoint==='final')return {executions:count('executions'),commits:count('journal')}
  throw Error('Unknown database checkpoint')
}
