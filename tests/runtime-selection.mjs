// One packed CLI, one app, both production runtimes. No registry or live DB.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {digest,json,root,serve} from './support.mjs'
import {testSDK} from './test-sdk.mjs'
import {launch} from '../standalone/tests/service.mjs'

const home=mkdtempSync(join(root,'.work/runtime-choice-'))
const app=join(home,'record-shop')
const cache=join(home,'cache')
const build=join(app,'.vessel/build')
const file=join(build,'manifest.json')
const report=join(build,'standalone.json')
const exe=join(app,'dist/record-shop')
const env={PATH:process.env.PATH,HOME:home,CI:'true',VESSEL_RUNTIME_CACHE:cache,
  npm_config_offline:'true',npm_config_registry:'http://127.0.0.1:1',PRIVATE_SETTING:'do-not-echo'}
function put(path,source) {
  mkdirSync(dirname(join(app,path)),{recursive:true})
  writeFileSync(join(app,path),source)
}
try {
  const bin=testSDK(app)
  const pg=join(root,'tests/production/postgres/node_modules')
  assert.ok(existsSync(join(pg,'pg/package.json')),'Install tests/production/postgres from its lockfile first')
  for(const name of ['pg','@types/pg']){
    const path=join(app,'node_modules',name)
    mkdirSync(dirname(path),{recursive:true})
    symlinkSync(join(pg,name),path)
  }
  copyFileSync(join(root,'tests/fixture/tsconfig.json'),join(app,'tsconfig.json'))
  const run=(status,...args)=>{
    const {status:actual,stdout,stderr}=spawnSync(process.execPath,[bin,...args],{cwd:app,env,encoding:'utf8',timeout:30000})
    assert.equal(actual,status,args.join(' ')+'\n'+stdout+'\n'+stderr)
    assert.doesNotMatch(stdout+stderr,/do-not-echo/)
    return status?stderr:stdout
  }
  const check=(...args)=>JSON.parse(run(0,'check','--json',...args))
  const inspect=()=>JSON.parse(run(0,'explain','/','--json')).build.runtime
  const start=async(engine,match)=>{
    const server=engine==='standalone'
      ? await launch(process.execPath,{cwd:app,env,args:[bin,'start','--port','0']})
      : await serve(app,{bin,env})
    try {
      const reply=await server.get('/')
      assert.equal(reply.status,200)
      assert.equal(reply.headers.get('x-bless-engine'),engine)
      const html=await reply.text()
      assert.match(html,match)
      assert.doesNotMatch(html,/do-not-echo|\.server\.ts|PostgreSQL|<script/)
      if(engine==='standalone')assert.match(server.logs(),/starting Blood \+ V8/)
    } finally {await server.stop()}
  }
  const source='lib/records.server.ts'
  const portable=`import {DatabaseSync} from "node:sqlite"
    export function title(){
      const db=new DatabaseSync(":memory:")
      try {return String(db.prepare("SELECT 'Vinyl' AS title").get()!.title)}
      finally {db.close()}
    }`
  const node=`import {Pool} from "pg"
    export function title(){return typeof Pool === 'function' ? "Pool available" : "missing"}`
  const page=`import {title} from "../lib/records.server"
    import type {PageProps} from "vessel-react"
    export function load(){return {album:title()}}
    export default function Page({data}:PageProps<typeof load>){return <h1>{data.album}</h1>}`
  put('app/page.tsx',page)
  put(source,portable)
  const choice={policy:'auto',selected:'standalone',reasons:[]}
  const initial=check()
  assert.deepEqual(initial.runtime,choice)
  assert.equal(initial.policySource,'preview')
  assert.equal(initial.applyCommand,'npx vessel build --runtime auto')
  const override=check('--runtime','node')
  assert.equal(override.policySource,'flag')
  assert.equal(override.applyCommand,'npx vessel build --runtime node')
  assert.ok(!existsSync(build)&&!existsSync(cache))
  // No implicit migration of existing builds or of the original opt-in flag.
  run(0,'build')
  assert.equal(json(file).runtime,undefined)
  await start('blood',/Vinyl/)
  put('vessel.config.json','{"runtime":"auto"}')
  assert.match(run(0,'build','--offline'),/Blood \+ V8 executable \(auto\)/)
  assert.deepEqual(json(file).runtime,choice)
  assert.deepEqual(inspect(),choice)
  const stable=[file,report,exe].map(digest)
  await start('standalone',/Vinyl/)
  assert.match(run(1,'start','--engine','node'),/owns its listener/)
  renameSync(report,report+'.saved')
  assert.match(run(1,'start'),/executable is unavailable/)
  renameSync(report+'.saved',report)
  renameSync(exe,exe+'.saved')
  assert.match(run(1,'start'),/regular executable/)
  symlinkSync(exe+'.saved',exe)
  assert.match(run(1,'start'),/regular executable/)
  renameSync(exe+'.saved',exe)
  put('app/page.tsx',page+'\nconst wrong:number="oops"')
  assert.match(run(1,'build','--offline'),/not assignable/)
  put('app/page.tsx',page)
  for(const flag of ['bad','AUTO',''])assert.match(run(1,'check','--runtime',flag),/runtime/)
  for(const args of [['--standalone','--runtime','auto'],['--target','linux-x64'],['--no-prerender']])
    assert.match(run(1,'build',...args),/standalone/)
  put('vessel.config.json','{"runtime":true}')
  assert.match(run(1,'build'),/runtime/)
  put('vessel.config.json','{"runtime":"auto"}')
  // A type or compatibility failure must not replace a working build.
  put(source,node)
  const dev=await serve(app,{bin,env,mode:'dev'})
  try {
    assert.match(dev.logs(),/Build preview .*Blood \+ Node.js/)
    assert.match(dev.logs(),/PostgreSQL/)
    assert.equal((await dev.get('/')).status,200)
  } finally {await dev.stop()}
  const preview=check()
  assert.equal(preview.state,'node')
  assert.equal(preview.policySource,'config')
  assert.equal(preview.applyCommand,'npm run build')
  const decision=preview.runtime
  assert.equal(decision.selected,'node')
  assert.deepEqual(decision.reasons.find(r=>r.message.includes('PostgreSQL'))?.chain,['app/page.tsx',source,'pg'])
  assert.match(run(1,'build','--runtime','standalone','--offline'),/pg|PostgreSQL/)
  assert.deepEqual([file,report,exe].map(digest),stable)
  await start('standalone',/Vinyl/)
  renameSync(join(app,'vendor'),join(home,'vendor'))
  renameSync(cache,join(home,'prior-cache'))
  const output=run(0,'build','--offline')
  assert.match(output,/Blood \+ Node.js \(auto\)/)
  assert.match(output,/PostgreSQL/)
  assert.ok(!existsSync(cache)&&!existsSync(report))
  assert.deepEqual(json(file).runtime,decision)
  assert.deepEqual(inspect(),decision)
  await start('blood',/Pool available/)
  const last=digest(file)
  put(source,portable)
  assert.match(run(1,'build','--offline'),/offline|runtime/i)
  assert.equal(digest(file),last)
  await start('blood',/Pool available/)
  // A layout can introduce a server dependency outside the page file.
  put('app/layout.tsx',`import type {ReactNode} from "react"
    import {version} from "node:process"
    export default function Layout({children}:{children:ReactNode}){
      return <main data-version={version}>{children}</main>
    }`)
  assert.match(run(1,'check'),/Server-only dependency/)
  put('node_modules/album-format/package.json',JSON.stringify({name:'album-format',type:'module',main:'index.js'}))
  put('node_modules/album-format/index.js','export const title="Vinyl"')
  put('node_modules/album-format/index.d.ts','export declare const title:string')
  put('app/layout.tsx',`import type {ReactNode} from "react"
    import {title} from "album-format"
    export default function Layout({children}:{children:ReactNode}){
      return <main data-title={title}>{children}</main>
    }`)
  const layoutDecision=check().runtime
  assert.equal(layoutDecision.selected,'node')
  assert.ok(layoutDecision.reasons.some(r=>r.chain?.includes('app/layout.tsx')))
  rmSync(join(app,'app/layout.tsx'))
  run(0,'build','--runtime','node')
  assert.deepEqual(json(file).runtime,{policy:'node',selected:'node',reasons:[]})
  await start('blood',/Vinyl/)
  // The executable implements only a few exports of some Node modules.
  // A normal static import can require Node even when its module is known.
  // The earlier failed offline download already created its staging directory.
  env.VESSEL_RUNTIME_CACHE=join(home,'builtins-cache')
  assert(!existsSync(env.VESSEL_RUNTIME_CACHE))
  const builtins=`import { setImmediate as afterTurn } from "node:timers/promises"
    import { createHash as hasher } from "node:crypto"
    export function title(){
      return typeof hasher === 'function' && typeof afterTurn === 'function' ? 'Node built-ins' : 'missing'
    }`
  put(source,builtins)
  const api=check()
  assert.equal(api.state,'node')
  assert.match(run(1,'check','--standalone'),/setImmediate/)
  for (const [module,name] of [['node:timers/promises','setImmediate'],['node:crypto','createHash']]) {
    const reason=api.runtime.reasons.find(r=>r.chain?.at(-1)===module)
    assert.deepEqual(reason?.chain,['app/page.tsx',source,module])
    assert(reason.message.includes(name),reason.message)
  }
  assert.match(run(0,'build','--offline'),/Blood \+ Node.js \(auto\)/)
  assert(!existsSync(env.VESSEL_RUNTIME_CACHE))
  assert.deepEqual(inspect(),api.runtime)
  await start('blood',/Node built-ins/)
  put(source,`import * as timers from 'node:timers/promises'
    export function title(){return typeof timers.setTimeout}`)
  const wholeModule=check().runtime
  assert.equal(wholeModule.selected,'node')
  assert.match(wholeModule.reasons[0].message,/namespace import/)
  put('lib/tick.server.ts',`export { setImmediate as tick } from 'node:timers/promises'`)
  put(source,`import { tick } from './tick.server'
    export function title(){return typeof tick}`)
  const forwarded=check().runtime
  assert.equal(forwarded.selected,'node')
  assert.deepEqual(forwarded.reasons[0].chain,['app/page.tsx',source,'lib/tick.server.ts','node:timers/promises'])
  assert.match(forwarded.reasons[0].message,/setImmediate/)
  put(source,`import { type BinaryLike, randomUUID as id } from 'node:crypto'
    import { setTimeout as delay } from 'node:timers/promises'
    export function title(){
      const label:BinaryLike = id()
      return typeof delay === 'function' && label.length===36 ? 'Portable' : 'missing'
    }`)
  assert.deepEqual(check().runtime,choice)
  renameSync(join(home,'vendor'),join(app,'vendor'))
  assert(!existsSync(env.VESSEL_RUNTIME_CACHE))
  run(0,'build','--offline')
  assert(existsSync(env.VESSEL_RUNTIME_CACHE))
  assert.deepEqual(inspect(),choice)
  await start('standalone',/Portable/)
  put(source,portable)
  run(0,'build','--standalone','--offline')
  assert.ok(existsSync(report))
  assert.equal(json(file).runtime,undefined)
  await start('blood',/Vinyl/)
  run(0,'build','--runtime','standalone','--offline')
  assert.equal(json(file).runtime.policy,'standalone')
  await start('standalone',/Vinyl/)
  console.log('Packed runtime choice, pins, activation, legacy starts, SQLite, pg and failed rebuild recovery passed')
} finally {rmSync(home,{recursive:true,force:true})}
