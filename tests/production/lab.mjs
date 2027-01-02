// Rehearse the packed SDK. Use the website lock for the previous SDK, and
// the packer's descriptor and SHA-512 for each runtime. No registry access.
import assert from 'node:assert/strict'
import { checkTestSpace } from './space.mjs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { command, digest, json, root, serve, text } from '../support.mjs'
import { testSDK, websiteSDK } from '../test-sdk.mjs'
import { createShop } from '../../examples/shop-actions/create.mjs'
import { launch } from '../../standalone/tests/service.mjs'

export const target = process.platform+'-'+process.arch
export const nav = 'application/vnd.vessel+json'
export const cookie = index => 'trial=t'+index
export { owner, storage } from './store.mjs'
const release = join(root,'.work/npm-release')
const fixture = import.meta.dirname

// The packaged rehearsal, local browser demo and Linux kit share one
// test-only gate. The generated shop contains no crash controls.
function instrument(app){
  function edit(file,change){
    const path=join(app,file),source=text(path)
    const result=change(source)
    assert.notEqual(result,source,'Update the first-save barrier in '+file)
    writeFileSync(path,result)
  }
  edit('app/account/ledger.server.ts',s=>s.replace('function pause(', 'export function pause('))
  const include='import { pause } from "../app/account/ledger.server"\n'
  edit('lib/reserved.server.ts',s=>{
    const hook='      if (!active && inserted.changes !== 1) throw Error("The first record was not saved")'
    assert.equal(s.split(hook).length,2)
    return include+s.replace(hook,hook+'\n      if (!active && request.headers.get("x-trial-hold") === "before") pause("first", "before")')
  })
  edit('lib/change.server.ts',s=>{
    const hook='  await setPick(request, slugs[0], intents[0] === "save")'
    assert.equal(s.split(hook).length,2)
    return include+s.replace(hook,hook+'\n  if (request.headers.get("x-trial-hold") === "after") pause("first", "after")')
  })
}

// Socket accounting on the regular server needs the packed launcher and
// regular build only. Keep this separate from every qualification path.
export function defaultProbe(from) {
  assert.ok(from)
  return setup({from,variant:false,publicPage:true},true)
}

export function prepare(options) {
  return setup(options,false)
}

function setup({from, candidate, variant=true, names=['A','B'], publicPage:requested=false,artifactTarget=target,
  compareShelves=false,noPrerender=false,retainBuildInputs=false,traceShelves=false,expireAttempt}={},probe) {
  assert.ok([target,'linux-arm64','linux-x64'].includes(artifactTarget))
  assert.ok([false,true,'dynamic','opt-in'].includes(requested))
  if(noPrerender){
    assert.ok(from&&!variant&&requested===true)
    assert.deepEqual(names,['A','B'])
  }
  if(compareShelves)assert.equal(requested,false)
  if(requested==='opt-in'||compareShelves){
    assert.equal(from,undefined,'Compare the same package for both settings')
    assert.equal(variant,false)
    assert.deepEqual(names,['A','B'])
  }
  mkdirSync(join(root,'.work'),{recursive:true})
  checkTestSpace(join(root,'.work'),'preparing the test apps')
  const home = mkdtempSync(join(root,'.work/rehearsal-'))
  // A demo can use an archived, receipt-checked package set from another
  // checkout. Keep the SDK and the native archive on the same manifest.
  const stage = candidate?.stage ?? release
  const packed = candidate?.manifest ?? json(join(stage,'manifest.json'))
  const hosts = json(join(root,'native/prebuilt/manifest.json')).hosts
  const assets = new Map(), builds = {}
  const env = {PATH:process.env.PATH,HOME:home,CI:'true',NODE_ENV:'production',
    VESSEL_RUNTIME_CACHE:join(home,'cache'),npm_config_offline:'true'}
  const cleanup = () => rmSync(home,{recursive:true,force:true})
  const report = {node:process.version,target:artifactTarget,runtime:packed.runtimes[artifactTarget],builds:{}}
  try {
    for (const name of names) {
      const publicPage=requested==='opt-in'?(name==='A'?'dynamic':true):requested
      const dir = join(home,name), app = join(dir,'shop'), isolated = join(dir,'isolated')
      createShop(app,{sdk:'vessel-react',reserve:!compareShelves||name==='B'})
      cpSync(join(fixture,'app'),join(app,'app'),{recursive:true})
      if(!compareShelves)instrument(app)
      if(expireAttempt!==undefined){
        // Only the refusal test expires a deadline between two durable
        // writes. Keep this out of timed builds and the shipped shop.
        assert.ok(!variant&&!compareShelves&&!probe&&Number.isSafeInteger(expireAttempt)&&expireAttempt>=0)
        const ledger=join(app,'app/account/ledger.server.ts')
        const source=text(ledger),hook='    stage = "admit"'
        assert.equal(source.split(hook).length,2)
        writeFileSync(ledger,source.replace(hook,hook+'\n    if (id === "intent-'+expireAttempt+'") until = performance.now()'))
      }
      if(publicPage){
        mkdirSync(join(app,'app/notes'))
        const notes=text(join(fixture,'notes.tsx'))
        const optIn='export const prerender = true\n'
        assert.equal(notes.split(optIn).length,2)
        writeFileSync(join(app,'app/notes/page.tsx'),publicPage==='dynamic'?notes.replace(optIn,''):notes)
      }
      // Record entry into the real shop action, including invalid and
      // duplicate forms that an idempotent INSERT could otherwise hide.
      const changes=join(app,'lib/change.server.ts')
      const writer=join(app,'lib/writer.server.ts')
      if(!existsSync(writer))copyFileSync(join(root,'examples/shop-actions/writer.server.ts'),writer)
      const source=text(changes).replace('export function changePick','export async function changePick')
      assert.ok(source.includes('export async function changePick')&&source.includes('  const slugs ='))
      writeFileSync(changes,'import { entered } from "../app/account/ledger.server"\n'+
        source.replace('  const slugs =','  await entered(request, formData)\n  const slugs ='))
      if(traceShelves){
        assert.ok(!compareShelves)
        // Opt-in diagnostic fixture only. Never change the measured release app.
        copyFileSync(join(fixture,'shelf-probe.ts'),join(app,'lib/shelf-probe.server.ts'))
        let traced='import { observe } from "./shelf-probe.server"\n'+text(changes)
        for(const [stage,call] of [['entry','entered(request, formData)'],['shelf','setPick(request, slugs[0], intents[0] === "save")']]){
          assert.equal(traced.split('await '+call).length,2)
          traced=traced.replace('await '+call,'await observe(request, "'+stage+'", () => '+call+')')
        }
        writeFileSync(changes,traced)
      }
      writeFileSync(join(app,'public/probe.txt'),'vessel-public\n')
      const title = 'New arrivals '+(variant ? name : 'Live')
      const page = join(app,'app/page.tsx')
      assert.match(text(page),/<h1>New arrivals<\/h1>/)
      writeFileSync(page,text(page).replace('<h1>New arrivals</h1>','<h1>'+title+'</h1>'))
      const sdk = name==='A' && from ? websiteSDK(from,{runtimeTarget:artifactTarget}) : {stage,manifest:packed}
      const bin = testSDK(app,{...sdk,target:artifactTarget,vendor:!probe})
      if(probe){
        assert.ok(!existsSync(join(app,'vendor')))
        command(app,['build'],env,bin)
        const manifest=json(join(app,'.vessel/build/manifest.json'))
        const {id,prerendered}=manifest
        assert.equal(prerendered.length,1)
        const {version,framework}=sdk.manifest
        report.builds[name]={id,version,sdk:framework.integrity}
        builds[name]={dir,app,bin,id,name,title,env}
        continue
      }
      const runtime = sdk.manifest.runtimes[artifactTarget]
      const raw = execFileSync('tar',['-xOzf',join(app,'vendor',runtime.filename),'package/runtime/host.json'])
      assert.equal(createHash('sha256').update(raw).digest('hex'),runtime.descriptor)
      const host = JSON.parse(raw)
      if(sdk.manifest===packed)assert.deepEqual(host,hosts[artifactTarget])
      const started = performance.now()
      const cross=artifactTarget===target?[]:['--target',artifactTarget]
      const live=noPrerender&&name==='B'
      command(app,['build','--standalone','--offline',...cross,...(live?['--no-prerender']:[])],env,bin)
      const buildMs = performance.now()-started
      const folder = join(app,'.vessel/build')
      const embedded = json(join(folder,'manifest.json'))
      const info = json(join(folder,'standalone.json'))
      assert.equal(info.target,artifactTarget)
      assert.equal(info.version,sdk.manifest.version)
      assert.equal(info.hostSha256,host.sha256)
      assert.equal(embedded.id,info.build)
      assert.match(info.js,/V8/i)
      assert.equal(info.output,'dist/shop')
      mkdirSync(isolated)
      const exe = join(isolated,'shop')
      // Both paths live on the same volume in this private test directory.
      // Move before verifying so the app cannot start a spare copy.
      renameSync(join(app,info.output),exe)
      let verified
      if(sdk.manifest===packed){
        verified=JSON.parse(command(app,['verify',exe,'--target',artifactTarget,'--json'],env,bin))
        assert.equal(verified.sha256,info.sha256)
        assert.equal(verified.prerendered,embedded.prerendered?.length??0)
        assert.equal(verified.prerenderDisabled,live)
      }
      if(noPrerender){
        // Keep both copies of the app unchanged. Only the new standalone
        // compiler gets the flag. The regular builds must still prerender.
        assert.ok(!embedded.prerendered?.length)
        assert.ok(!info.prerender?.pages)
        if(live){
          assert.equal(info.prerender.disabled,true)
          report.live={source:digest(join(app,'app/notes/page.tsx'))}
        }
      }
      assert.equal(digest(exe),info.sha256)
      assert.deepEqual(readdirSync(isolated),['shop'])
      assert.ok(!existsSync(join(app,info.output)))
      if(!retainBuildInputs){
        rmSync(join(app,'vendor',runtime.filename))
        // A different package cannot reuse the old extraction. Release it
        // before signing the next executable. Keep warm build trials intact.
        if(runtime.integrity!==packed.runtimes[artifactTarget].integrity)
          rmSync(join(home,'cache'),{recursive:true,force:true})
      }
      // Exercise the regular build command too. Never start the Node
      // replica on the private server tree left by --standalone.
      const regularStart=performance.now()
      command(app,['build'],env,bin)
      const regularBuildMs=performance.now()-regularStart
      const {id,assets:files,routes,prerendered}=json(join(folder,'manifest.json'))
      if(publicPage===true)assert.equal(prerendered.length,1)
      else{
        assert.equal(id,embedded.id)
        if(publicPage==='dynamic')assert.ok(!prerendered?.length&&!embedded.prerendered?.length)
      }
      assert.deepEqual(files.filter(f=>f.kind==='asset'),embedded.assets.filter(f=>f.kind==='asset'))
      assert.equal(digest(exe),info.sha256)
      for (const entry of files) {
        if (entry.kind!=='asset') continue
        const bytes=readFileSync(join(folder,entry.file))
        if (assets.has(entry.path)) assert.deepEqual(bytes,assets.get(entry.path).bytes)
        if (entry.path.endsWith('.js'))
          assert.doesNotMatch(bytes.toString(),/BLESS_SHOP_SERVER_ONLY|TRIAL_DB|INSERT INTO journal|INSERT INTO picks|private-member-|node:sqlite|pending_shelves|first_saves/)
        assets.set(entry.path,{type:entry.type,bytes})
      }
      const shelf=routes.find(r=>r.pattern==='/')
      const initial=shelf.js.map(url=>files.find(a=>a.path===url))
      const saved=routes.find(r=>r.pattern==='/saved')
      const savedScripts=Object.fromEntries(saved.js.map(url=>[url,assets.get(url).bytes.length]))
      report.builds[name]={id,version:info.version,sdk:sdk.manifest.framework.integrity,
        ...(verified && {verified}),executableBytes:info.bytes,executable:info.sha256,host:info.hostSha256,embeddedId:embedded.id,runtime,js:info.js,buildMs,regularBuildMs,savedScripts,
        jsBytes:initial.reduce((n,a)=>n+a.bytes,0),jsWire:initial.reduce((n,a)=>n+(a.compressed?a.gzip:a.bytes),0)}
      builds[name]={dir,app,bin,exe,isolated,id,embeddedId:embedded.id,name,title,env}
    }
    if (names.length===2 && variant) assert.notEqual(builds.A.id,builds.B.id)
    if(noPrerender)for(const b of Object.values(builds))
      assert.equal(digest(join(b.app,'app/notes/page.tsx')),report.live.source)
    if(requested==='opt-in'){
      const contents=b=>text(join(b.app,'app/notes/page.tsx'))
      assert.equal(contents(builds.A),contents(builds.B).replace('export const prerender = true\n',''))
    }
    // Neither server should rely on an extracted host after assembly.
    if(!retainBuildInputs)rmSync(join(home,'cache'),{recursive:true,force:true})
    return {home,builds,assets,report,cleanup,traceShelves}
  } catch (error) {
    cleanup()
    throw error
  }
}

export function renderer(pid) {
  // Match the child launched by *this* listener, never a global Node process.
  if(process.platform==='linux'){
    const task='/proc/'+pid+'/task'
    const children=new Set()
    for(const name of readdirSync(task)){
      const path=join(task,name,'children')
      if(!existsSync(path))continue
      for(const child of text(path).trim().split(/\s+/).filter(Boolean)){
        const args=text('/proc/'+child+'/cmdline').split('\0')
        if(args.some(arg=>arg.endsWith('/renderer.mjs')))children.add(Number(child))
      }
    }
    assert.equal(children.size,1,'Expected one renderer child of the test listener')
    return [...children][0]
  }
  const rows=execFileSync('ps',['-ax','-o','pid=,ppid=,command='],{encoding:'utf8',maxBuffer:8<<20})
    .split('\n').map(line=>line.trim().split(/\s+/))
    .filter(([,parent,...args])=>Number(parent)===pid && args.some(arg=>arg.endsWith('/renderer.mjs')))
  assert.equal(rows.length,1,'Expected one renderer child of the test listener')
  return Number(rows[0][0])
}

export async function replica(build,engine,store,origin,{workers=1,metrics=false,generation=0}={}) {
  assert.ok(['blood','standalone'].includes(engine))
  const instance=build.name+'-'+engine
  const base={...store.env,VESSEL_ORIGIN:origin,TRIAL_INSTANCE:instance}
  const v8=engine==='standalone'
  const prefix=join(store.folder,instance+(generation?'-'+generation:''))
  const settings=metrics ? {VESSEL_METRICS_FILE:prefix+'.metrics',
    ...(metrics===true && {VESSEL_LOG_FILE:prefix+'.log'})} : {}
  const started=performance.now()
  const server=v8
    ? await launch(build.exe,{cwd:build.isolated,env:{...base,...settings},workers})
    : await serve(build.app,{engine,bin:build.bin,env:{...build.env,...base,...(metrics===true?{VESSEL_ACCESS_LOG:'json'}:{})}})
  const startupMs=performance.now()-started
  let closed=false
  const verify=()=>{
    const privateData=/runout(?:_tab_[0-9a-f]{24})?=[0-9a-f]{48}|trial=t\d+|private-member-|INSERT INTO (journal|picks)|BLESS_SHOP_SERVER_ONLY|invalid\.operation/i
    assert.doesNotMatch(server.logs(),privateData)
    if(v8&&metrics===true){
      const path=prefix+'.log'
      assert.ok(existsSync(path),'Missing structured access log')
      const log=text(path)
      assert.doesNotMatch(log,privateData)
      for(const line of log.split('\n').filter(Boolean))assert.ok(JSON.parse(line).id)
    }
  }
  const close=async()=>{
    if(closed)return
    closed=true
    await server.stop()
    verify()
  }
  const kill=async()=>{
    if(v8){
      const stopped=once(server.child,'exit')
      assert.ok(server.child.kill('SIGKILL'))
      const [code,signal]=await stopped
      assert.equal(code,null)
      assert.equal(signal,'SIGKILL')
      closed=true
      verify()
    } else {
      process.kill(renderer(server.pid),'SIGKILL')
    }
  }
  try {
    const probe=await server.get('/health')
    assert.equal(probe.status,200)
    assert.equal(probe.headers.get('x-bless-engine'),engine)
    assert.deepEqual(await probe.json(),{instance,member:null})
    return {...server,instance,engine,build,prefix,close,kill,startupMs,readyMs:performance.now()-started}
  } catch (error) {
    await close()
    throw error
  }
}
