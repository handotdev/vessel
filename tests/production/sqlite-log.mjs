// Run the regular renderer through both listeners. Exercise a real SQLite
// capacity limit in memory, without exhausting a filesystem or relying on a
// host-specific filesystem error. The embedded V8 host has separate logging.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build, cli, eventually, root, serve, text } from '../support.mjs'
import { testSDK } from '../test-sdk.mjs'

const args = process.argv.slice(2)
const packed = args[0] === '--packed'
assert.deepEqual(args, packed ? ['--packed'] : [])
const page = `
  import { DatabaseSync } from 'node:sqlite'
  let attempts = 0, saved = 0
  export function action({formData}:{formData:FormData}) {
    attempts++
    const db = new DatabaseSync(':memory:')
    try {
      db.exec('CREATE TABLE private_records(value INTEGER UNIQUE); INSERT INTO private_records VALUES(1)')
      switch (formData.get('mode')) {
        case 'full': db.exec('PRAGMA max_page_count=3; INSERT INTO private_records VALUES(zeroblob(1048576))'); break
        case 'duplicate': db.exec('INSERT INTO private_records VALUES(1)'); break
        case 'readonly': db.exec('PRAGMA query_only=ON; INSERT INTO private_records VALUES(2)'); break
        case 'other': throw Error('PRIVATE_EXCEPTION SQLITE_FULL')
        case 'save': db.exec('INSERT INTO private_records VALUES(2)'); break
        default: throw Error('Bad fixture')
      }
      saved++
    } finally { db.close() }
  }
  export function load() { return {attempts,saved} }
  export default function Page() { return <main><form method="post"><button>Save</button></form></main> }
`
const sensitive = /PRIVATE_|private_records|zeroblob|ERR_SQLITE_ERROR|errcode|errno|errstr/i
const hidden = /SQLITE_|database is full|UNIQUE constraint|readonly database/i
const records = server => server.logs().split('\n')
  .filter(line => line.startsWith('{"event":"vessel.request"') && line.endsWith('}'))
  .map(line => JSON.parse(line))

async function check(app, bin, engine, enabled, env) {
  const server = await serve(app,{bin,engine,env:{...env,VESSEL_ACCESS_LOG:enabled?'json':'off'}})
  const ids = new Set()
  const cases = [
    ['full','SQLITE_FULL'],['duplicate','SQLITE_CONSTRAINT'],['readonly','SQLITE_READONLY'],
    ['other',undefined],['save',undefined]
  ]
  try {
    for (const [mode,expected] of cases) {
      const response = await server.get('/',{
        method:'POST',redirect:'manual',headers:{origin:server.url,cookie:'viewer=PRIVATE_COOKIE'},
        body:new URLSearchParams({mode,note:'PRIVATE_FORM'})
      })
      const status = mode === 'save' ? 303 : 500
      assert.equal(response.status,status)
      assert.match(response.headers.get('cache-control') ?? '',/no-store/)
      assert.equal(response.headers.has('retry-after'),false)
      const client = JSON.stringify([...response.headers]) + await response.text()
      assert.doesNotMatch(client,sensitive)
      assert.doesNotMatch(client,hidden)
      const id = response.headers.get('x-vessel-request-id')
      if (!enabled) { assert.equal(id,null); continue }
      assert.ok(id && !ids.has(id))
      ids.add(id)
      const row = await eventually(() => records(server).find(row => row.requestId === id))
      assert.equal(row.engine,engine)
      assert.equal(row.status,status)
      assert.equal(row.method,'POST')
      assert.equal(row.stoppedAt,status === 500 ? 'action()' : undefined)
      assert.equal(row.sqlite,expected,engine + ' ' + mode)
    }
    const accept = packed ? 'application/vnd.vessel+json' : 'application/vnd.bless+json'
    const read = await server.get('/',{headers:{accept}})
    assert.equal(read.status,200)
    assert.deepEqual((await read.json()).data,{attempts:cases.length,saved:1})
  } finally { await server.stop() }
  const rows = records(server)
  assert.equal(rows.length,enabled ? cases.length + 1 : 0)
  if (enabled) {
    assert.deepEqual(new Set(rows.filter(row => row.method === 'POST').map(row => row.requestId)),ids)
    assert.equal(rows.find(row => row.method === 'GET').sqlite,undefined)
  } else assert.doesNotMatch(server.logs(),hidden)
  assert.doesNotMatch(server.logs(),sensitive)
  const trace = text(join(app,packed ? '.vessel' : '.bless','build','requests.json'))
  assert.doesNotMatch(trace,sensitive)
  assert.doesNotMatch(trace,hidden)
  console.log(engine,enabled?'json':'off','verified four failures, one fresh save and one read')
}

mkdirSync(join(root,'.work'),{recursive:true})
const app = mkdtempSync(join(root,'.work/sqlite-log-'))
try {
  mkdirSync(join(app,'app'))
  writeFileSync(join(app,'tsconfig.json'),text(join(root,'tests/fixture/tsconfig.json')))
  writeFileSync(join(app,'app/page.tsx'),page)
  const env = {PATH:process.env.PATH, HOME:app, CI:'1', npm_config_offline:'true'}
  const bin = packed ? testSDK(app,{vendor:false}) : cli
  build(app,env,bin)
  for (const engine of ['blood','node'])
    for (const enabled of [true,false]) await check(app,bin,engine,enabled,env)
} finally {
  rmSync(app,{recursive:true,force:true})
}
