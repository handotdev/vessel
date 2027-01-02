import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { basename, join, resolve } from 'node:path'
import { command, digest, json, root, serve, text } from '../../support.mjs'
import { testSDK, websiteSDK } from '../../test-sdk.mjs'
import { launch } from '../../../standalone/tests/service.mjs'
import { round } from '../measure.mjs'
import { checkTestSpace } from '../space.mjs'
import { checkPlacement } from './report.mjs'

const target=process.platform+'-'+process.arch
const stage=join(root,'.work/npm-release')

function seed(path) {
  const db=new DatabaseSync(path)
  try {
    db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      BEGIN;
      CREATE TABLE items(id INTEGER PRIMARY KEY,name TEXT,category TEXT,cents INTEGER);
      CREATE TABLE sessions(sid TEXT PRIMARY KEY,username TEXT);
      CREATE TABLE cart(id INTEGER PRIMARY KEY,quantity INTEGER);
      INSERT INTO sessions VALUES ('violet','Violet Finch'),('fern','Fern Pine');
      INSERT INTO cart VALUES(1,1);
    `)
    const item=db.prepare('INSERT INTO items VALUES(?,?,?,?)')
    for(let id=1;id<=2000;id++){
      const i=id-1
      const name=['Trail','River','Alpine','Forest','Coast'][i%5]+' '+['Pack','Boots','Shell'][i%3]+' '+id
      item.run(id,name,['gear','clothes','shoes','extras'][i%4],250+i*71%17300)
    }
    db.exec('COMMIT')
    assert.equal(db.prepare('PRAGMA synchronous').get().synchronous,2)
  } finally {db.close()}
}

// Use the same storefront with a counter in the layout, in the page,
// or absent. The last variant checks the cost of plain HTML forms.
function writeFixture(app,position) {
  const folder=join(import.meta.dirname,'fixture')
  const hash=createHash('sha256')
  cpSync(join(root,'examples/shelf/tsconfig.json'),join(app,'tsconfig.json'))
  cpSync(folder,app,{recursive:true})
  hash.update(text(join(app,'tsconfig.json')))
  const marker='<aside><Counter /></aside>'
  for(const file of readdirSync(folder,{recursive:true}).sort()) {
    if(!/\.(?:tsx?|css)$/.test(file))continue
    const path=join(app,file)
    let input=text(path)
    if(position!=='layout') {
      if(file==='app/layout.tsx') input=input.replace("import { Counter } from './Counter'\n",'').replace(marker,'')
      else if(position==='page'&&basename(file)==='page.tsx'){
        const prefix=file.includes('[page]')?'../../':'../'
        input="import { Counter } from '"+prefix+"Counter'\n"+input.replace('return <section>','return <section>'+marker)
      }
      writeFileSync(path,input)
    }
    hash.update(file+'\0'+input+'\0')
  }
  return hash.digest('hex')
}

function entries(build) {
  const assets=new Map(build.assets.map(a=>[a.path,a]))
  assert.equal(build.prerendered?.length??0,0)
  return Object.fromEntries(build.routes.map(route=>{
    const wire=route.js.map(path=>{
      const a=assets.get(path)
      return a.compressed ? a.gzip : a.bytes
    })
    return [route.pattern,{mode:route.delivery.mode,widgets:route.widgets??[],files:wire.length,
      js:wire.reduce((n,v)=>n+v,0),paths:route.js}]
  }))
}

function compile(home,version,engine,position,sdk) {
  const dir=join(home,version+'-'+engine)
  const app=join(dir,'store')
  mkdirSync(app,{recursive:true})
  const source=writeFixture(app,position)
  const standalone=engine==='standalone'
  const bin=testSDK(app,{...sdk,target,vendor:standalone})
  const env={HOME:home,PATH:process.env.PATH,NODE_ENV:'production',CI:'true',
    VESSEL_RUNTIME_CACHE:join(home,'cache'),npm_config_offline:'true'}
  const args=standalone?['build','--standalone','--offline']:['build']
  if(standalone && version==='B')args.push('--no-prerender')
  const t=performance.now()
  command(app,args,env,bin)
  const ms=round(performance.now()-t)
  const build=json(join(app,'.vessel/build/manifest.json'))
  const routes=entries(build)
  const report={source,version:sdk.manifest.version,sdk:sdk.manifest.framework.integrity,engine,
    build:build.id,ms,flags:args,routes}
  const cwd=join(dir,'isolated')
  const exe=join(cwd,'store')
  if(standalone){
    const record=json(join(app,'.vessel/build/standalone.json'))
    assert.equal(record.build,build.id)
    assert.equal(record.target,target)
    assert.equal(record.output,'dist/store')
    assert.match(record.js,/V8/i)
    mkdirSync(cwd)
    renameSync(join(app,record.output),exe)
    const hash=digest(exe)
    assert.equal(hash,record.sha256)
    if(version==='B'){
      const verified=JSON.parse(command(app,['verify',exe,'--target',target,'--json'],env,bin))
      assert.equal(verified.sha256,hash)
      assert.equal(verified.prerendered,0)
      assert.equal(verified.prerenderDisabled,true)
    }
    report.binary=hash
    report.host=record.hostSha256
  }
  async function start(path,origin) {
    const vars={STORE_DB:path,...origin&&{VESSEL_ORIGIN:origin}}
    if(standalone)assert.deepEqual(readdirSync(cwd),['store'])
    const started=performance.now()
    const server=standalone?await launch(exe,{cwd,env:vars}):
      await serve(app,{engine,bin,env:{...env,...vars}})
    return {...server,engine,routes,plain:position==='plain',readyMs:round(server.readyMs??performance.now()-started)}
  }
  console.log(version,engine,position,report.version,ms+' ms',routes['/catalog/[page]']?.js+' bytes')
  return {start,report}
}

export function prepareStore(from,position,engines) {
  assert(['layout','page','plain'].includes(position))
  mkdirSync(join(root,'.work'),{recursive:true})
  checkTestSpace(join(root,'.work'),'preparing storefront comparison')
  const home=mkdtempSync(join(root,'.work/store-'))
  const path=join(home,'store.sqlite')
  const cleanup=()=>rmSync(home,{recursive:true,force:true})
  try {
    seed(path)
    const builds={}
    const input={A:websiteSDK(resolve(from),{runtimeTarget:target}),B:{stage,manifest:json(join(stage,'manifest.json'))}}
    for(const engine of engines)for(const v of ['A','B']){
      const build=compile(home,v,engine,position,input[v])
      if(v==='B'&&position!=='plain')checkPlacement(position,builds['A-'+engine].report,build.report)
      builds[v+'-'+engine]=build
    }
    const sources=new Set(Object.values(builds).map(b=>b.report.source))
    assert.equal(sources.size,1)
    return {home,path,builds,cleanup}
  }catch(error){cleanup();throw error}
}
