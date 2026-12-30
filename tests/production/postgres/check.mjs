// Runs only inside the temporary PostgreSQL network namespace.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from 'pg'
import { eventually, serve } from './support.mjs'

const db=new Client({host:'127.0.0.1',user:'trial',database:'trial',application_name:'rehearsal',connectionTimeoutMillis:2000})
const app=process.cwd(), bin=join(app,'node_modules/vessel-react/bin/vessel.mjs')
const query=async(text,values)=>(await db.query(text,values)).rows
const migrations=[
  `CREATE TABLE members(owner text PRIMARY KEY,token text UNIQUE NOT NULL,revision int NOT NULL DEFAULT 0,active bool NOT NULL DEFAULT true);
   INSERT INTO members(owner,token) VALUES ('private-a','t0'),('private-b','t1');
   CREATE TABLE journal(owner text NOT NULL REFERENCES members(owner),operation text NOT NULL,revision int NOT NULL,
     PRIMARY KEY(owner,operation),UNIQUE(owner,revision))`,
  `ALTER TABLE journal ADD COLUMN recorded timestamptz NOT NULL DEFAULT now();
   CREATE INDEX active_member ON members(token) WHERE active`
]
async function upgrade(version){
  await query('BEGIN')
  try {
    await query('CREATE TABLE IF NOT EXISTS migrations(version int PRIMARY KEY)')
    const applied=(await query('SELECT version FROM migrations ORDER BY version')).map(r=>r.version)
    for(let i=1;i<=version;i++){
      if(applied.includes(i))continue
      await query(migrations[i-1])
      await query('INSERT INTO migrations VALUES ($1)',[i])
    }
    await query('COMMIT')
  } catch(error){await query('ROLLBACK');throw error}
}
const live=new Map(), totals={}
async function open(name){
  const server=await serve(app,{bin,engine:'blood',env:{...process.env,REPLICA:name,VESSEL_ACCESS_LOG:'json'}})
  live.set(name,server)
  return server
}
async function close(name){
  const server=live.get(name)
  await server.stop()
  live.delete(name)
  assert.doesNotMatch(server.logs(),/private-[ab]|PRIVATE_|trial=t\d|INSERT INTO|UPDATE members|callbacks exceeded|callback failed|handles open/)
  assert.equal(readFileSync(name+'.closed','utf8'),'closed')
  assert.equal((await query('SELECT pid FROM pg_stat_activity WHERE application_name=$1',[name])).length,0)
}
async function view(server,user,revision,{operation,expected=200,base=revision-1,rendered=user}={}){
  const headers={accept:'application/vnd.vessel+json',cookie:'trial=t'+user,origin:server.url}
  const result=await server.get('/picks',{headers,redirect:'manual',...(operation && {
    method:'POST',body:new URLSearchParams({operation,revision:String(base),expectedOwner:rendered===0?'private-a':'private-b'})
  })})
  const body=await result.text()
  totals[result.status]=(totals[result.status]??0)+1
  assert.equal(result.status,expected,body.slice(0,220))
  assert.equal(result.headers.get('x-bless-engine'),'blood')
  assert.match(result.headers.get('cache-control'),/no-store/)
  assert.doesNotMatch(body,/pg_stat|node_modules|INSERT INTO|trial=t\d|postgres:|SELECT owner/)
  if(expected===200 || expected===422){
    assert.deepEqual(JSON.parse(body).data,{owner:user===0?'private-a':'private-b',revision})
    if(expected===422)assert.equal(JSON.parse(body).actionData.error,'Refresh the record')
  }else if(expected===409){
    assert.doesNotMatch(body,/private-[ab]/)
    assert.equal(JSON.parse(body).error.status,409)
  }
}
async function blocked(server,replica,revision,op,kill=false){
  await query('BEGIN')
  await query("SELECT owner FROM members WHERE owner='private-a' FOR UPDATE")
  const pending=view(server,0,revision,{operation:op,expected:kill?503:200})
  try {
    const waiter=await eventually(async()=>{
      await query('SELECT pg_stat_clear_snapshot()')
      return (await query("SELECT pid FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock'",[replica]))[0]
    },2500)
    if(kill){
      assert.equal((await query('SELECT pg_terminate_backend($1) AS stopped',[waiter.pid]))[0].stopped,true)
      await pending
    }else{
      const closing=close(replica)
      await wait(80)
      assert.ok(live.has(replica),'Shutdown returned while a write was still locked')
      await query('COMMIT')
      await Promise.all([pending,closing])
    }
  } finally {
    if(kill || live.has(replica))await query('ROLLBACK')
    await pending
  }
}
await db.connect()
try{
  const version=(await query('SHOW server_version'))[0].server_version
  await upgrade(1)
  const a=await open('alpha')
  await view(a,1,1,{operation:'first',rendered:0,expected:409})
  assert.deepEqual(await query('SELECT owner FROM journal'),[])
  await view(a,0,1,{operation:'first'})
  await upgrade(2)
  await upgrade(2)
  const b=await open('bravo')
  await view(b,0,1)
  await Promise.all([a,b].map(server=>view(server,0,2,{operation:'same'})))
  await view(a,0,2,{operation:'stale',base:1,expected:422})
  await view(b,1,0)
  await Promise.all(Array.from({length:36},(_,i)=>view(i%2?a:b,i%2,i%2?0:2)))
  const pools=await query("SELECT pid,application_name FROM pg_stat_activity WHERE application_name IN ('alpha','bravo') AND state='idle'")
  assert.ok(pools.length>=2 && pools.length<=6)
  for(const {pid} of pools)assert.ok((await query('SELECT pg_terminate_backend($1) AS stopped',[pid]))[0].stopped)
  for(const server of [a,b])await eventually(()=>server.logs().includes('Trial pool released'))
  await view(a,0,2)
  await view(b,1,1,{operation:'first'})
  await blocked(a,'alpha',3,'interrupted',true)
  assert.equal((await query("SELECT * FROM journal WHERE operation='interrupted'")).length,0)
  await view(b,0,2)
  await view(a,0,3,{operation:'interrupted'})
  await blocked(a,'alpha',4,'drained')
  await view(b,0,4)
  await query("UPDATE members SET active=false WHERE token='t1'")
  await view(b,1,1,{expected:401})
  await close('bravo')
  assert.deepEqual(await query('SELECT version FROM migrations ORDER BY version'),[{version:1},{version:2}])
  assert.deepEqual(totals,{200:47,401:1,409:1,422:1,503:1})
  assert.deepEqual((await query('SELECT owner,operation,revision FROM journal WHERE recorded IS NOT NULL ORDER BY owner,revision'))
    .map(r=>[r.owner,r.operation,r.revision]),[
    ['private-a','first',1],['private-a','same',2],['private-a','interrupted',3],['private-a','drained',4],['private-b','first',1]
  ])
  const result={postgres:version,driver:'pg',node:process.version,platform:process.platform,arch:process.arch,
    totals,migrations:2,reconnected:pools.length,interrupted:1,effects:5,openConnections:0}
  if(process.argv[3]==='compare'){
    const {compareDatabase}=await import('./compare.mjs')
    result.comparison=await compareDatabase(query,process.argv[2])
  }else if(process.argv[2]){
    const {exercise}=await import('./upgrade.mjs')
    result.load=await exercise(query,process.argv[2],process.argv[3]==='retention')
  }
  console.log(JSON.stringify(result))
} finally {
  await Promise.all([...live.values()].map(server=>server.stop()))
  await db.end()
}
