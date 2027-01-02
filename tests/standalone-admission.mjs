// Verify cooperative writer admission in an actual packed executable.
// A normal busy exec still throws and must still reach dbBusy.
import assert from 'node:assert/strict'
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {launch} from '../standalone/tests/service.mjs'
import {testSDK} from './test-sdk.mjs'
import {command,digest,root} from './support.mjs'

const home=mkdtempSync(join(root,'.work/admission-'))
const app=join(home,'admission'),isolated=join(home,'isolated'),exe=join(isolated,'admission')
const env={HOME:home,PATH:process.env.PATH,VESSEL_RUNTIME_CACHE:join(home,'cache'),npm_config_offline:'true'}
const file=join(home,'events.sqlite'),metrics=join(home,'metrics')
const db=new DatabaseSync(file)
let server
try{
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE changes (id INTEGER PRIMARY KEY) STRICT')
  const bin=testSDK(app)
  mkdirSync(join(app,'app/probe'),{recursive:true})
  copyFileSync(join(root,'tests/fixture/tsconfig.json'),join(app,'tsconfig.json'))
  writeFileSync(join(app,'app/page.tsx'),'export default function Page(){return <main>Admission</main>}')
  writeFileSync(join(app,'app/probe/route.ts'),`
    import { DatabaseSync } from "node:sqlite"
    type Store = DatabaseSync & { tryBeginImmediate(): boolean }
    let db: Store
    export async function GET(request: Request) {
      if (!db?.isOpen) db = new DatabaseSync(process.env.TEST_DB!, {timeout: 5}) as Store
      const mode = new URL(request.url).searchParams.get("mode")
      if (mode === "close") {
        db.close()
        try { db.tryBeginImmediate() } catch { return Response.json("closed") }
        throw Error("used a closed database")
      }
      if (mode === "ordinary") {
        try { db.exec("BEGIN IMMEDIATE") }
        catch (error) {
          const e = error as {code: string, errcode: number}
          return Response.json([e.code, e.errcode & 255, db.isTransaction])
        }
        throw Error("writer lock missing")
      }
      if (typeof db.tryBeginImmediate !== "function") return Response.json("missing")
      if (!db.tryBeginImmediate()) return Response.json(["deferred", db.isTransaction])
      if (!db.isTransaction) throw Error("transaction missing")
      db.exec("INSERT INTO changes DEFAULT VALUES")
      if (mode === "nested") {
        try { db.tryBeginImmediate() }
        catch (error) {
          const e = error as {code: string, errcode: number}
          const result = [e.code, e.errcode, db.isTransaction]
          db.exec("ROLLBACK")
          return Response.json(result)
        }
        throw Error("nested writer accepted")
      }
      if (mode === "abandon") {
        await Promise.resolve()
        return Response.json("stale")
      }
      db.exec("COMMIT")
      return Response.json(["committed", db.isTransaction])
    }
  `)
  command(app,['build','--standalone','--offline'],env,bin)
  mkdirSync(isolated)
  copyFileSync(join(app,'dist/admission'),exe)
  const info=JSON.parse(command(app,['verify',exe,'--json'],env,bin))
  assert.equal(info.sha256,digest(exe))
  assert.deepEqual(readdirSync(isolated),['admission'])
  server=await launch(exe,{cwd:isolated,workers:1,env:{TEST_DB:file,VESSEL_METRICS_FILE:metrics}})
  async function visit(mode,status=200){
    const response=await server.get('/probe?mode='+mode)
    assert.equal(response.headers.get('x-bless-engine'),'standalone')
    assert.equal(response.status,status)
    if(status===200)return response.json()
    assert.doesNotMatch(await response.text(),/INSERT|SQLite|stale/)
  }
  const changes=()=>db.prepare('SELECT count(*) AS n FROM changes').get().n
  db.exec('BEGIN IMMEDIATE')
  try{
    assert.deepEqual(await visit('ordinary'),['ERR_SQLITE_ERROR',5,false])
    for(let i=0;i<3;i++)assert.deepEqual(await visit('try'),['deferred',false])
  }finally{db.exec('ROLLBACK')}
  assert.equal(changes(),0)
  assert.deepEqual(await visit('nested'),['ERR_SQLITE_ERROR',1,true])
  assert.equal(changes(),0)
  await visit('abandon',500)
  assert.equal(changes(),0)
  assert.deepEqual(await visit('save'),['committed',false])
  assert.equal(await visit('close'),'closed')
  assert.equal(changes(),1)
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
  const running=server
  server=undefined
  await running.stop()
  const last=JSON.parse(readFileSync(metrics,'utf8').trimEnd().split('\n').at(-1))
  assert.deepEqual([last.dbBusy,last.dbErrors,last.dbWriteDeferrals,last.dbRollbacks],[1,1,3,1])
  console.log('Verified SQLite writer admission, rollback, busy errors and recovery',info.sha256)
}finally{
  db.close()
  try{await server?.stop()}finally{rmSync(home,{recursive:true,force:true})}
}
