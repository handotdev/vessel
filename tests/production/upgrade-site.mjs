// Exercise a real install, replacement and lockfile rollback. Only the
// disposable checkout sees a private SDK or a vendor directory.
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {constants,copyFileSync,cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {parseArgs,promisify} from 'node:util'
import {launch} from '../../standalone/tests/service.mjs'
import {command,digest,eventually,execute,json,root,serve,watchErrors} from '../support.mjs'
import {testBrowser} from '../release-browser.mjs'
import {localRegistry} from '../npm-registry.mjs'
import {checked,websiteSDK} from '../test-sdk.mjs'
import {certificate,proxy} from './proxy.mjs'

const {values}=parseArgs({options:{
  checkout:{type:'string'},fingerprint:{type:'string'},from:{type:'string'},output:{type:'string'},browser:{type:'boolean'},'save-executable':{type:'string'}
}})
assert.ok(values.checkout&&values.fingerprint&&values.from&&values.output&&!existsSync(values.output),
  'Pass --checkout <packed checkout> --fingerprint <receipt SHA-256> --from <old SDK> --output <new file>')
const destination=values['save-executable']
if(destination)assert.ok(!existsSync(destination)&&resolve(destination)!==resolve(values.output))
const checkout=resolve(values.checkout),stage=join(checkout,'.work/npm-release')
const receipt=join(stage,'receipt.json')
assert.equal(digest(receipt),values.fingerprint)
const {commit,release,native}=json(receipt)
assert.deepEqual(release,json(join(stage,'manifest.json')))
const old=websiteSDK(resolve(values.from))
const target=process.platform+'-'+process.arch
const runtime=release.runtimes[target]
assert.equal(runtime.hostSha256,native.hosts[target].sha256)
assert.notEqual(old.manifest.version,release.version)
const site=join(root,'examples/docs')
const original=json(join(site,'package.json')),lock=json(join(site,'package-lock.json'))
assert.match(original.name,/^[a-z0-9][a-z0-9-]*$/)
assert.match(runtime.filename,/^[a-z0-9.-]+\.tgz$/)
const packageKey='node_modules/vessel-react'
const report={commit,target,receipt:values.fingerprint,previous:old.manifest.version,current:release.version,
  node:process.version,lock:digest(join(site,'package-lock.json')),source:digest(join(site,'package.json'))}
assert.equal(original.dependencies['vessel-react'],report.previous)
assert.equal(lock.packages[packageKey].integrity,old.manifest.framework.integrity)
const copy=(a,b)=>copyFileSync(a,b,constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE)
const home=mkdtempSync(join(tmpdir(),'vessel-upgrade-'))
const cache=join(home,'cache'),app=join(home,original.name),alone=join(home,'server')
const env={HOME:home,TMPDIR:home,PATH:process.env.PATH,CI:'true',npm_config_cache:cache,
  npm_config_offline:'true',npm_config_userconfig:'/dev/null',npm_config_globalconfig:join(home,'global.npmrc'),
  npm_config_update_notifier:'false',npm_config_audit:'false',npm_config_fund:'false',
  VESSEL_RUNTIME_CACHE:join(home,'runtime')}
const bin=join(app,'node_modules/.bin/vessel')
const npm=(...args)=>execute('npm',args,app,env)
const cli=(...args)=>command(app,args,env,bin)
const build=join(app,'.vessel/build')
const assets=new Map()

// Seed an empty cache from only the website's pinned tarballs. No npm
// index, user credentials, previous build outputs or installed dependencies.
function lockedInputs(){
  const ids=new Set()
  for(const [name,item] of Object.entries(lock.packages)){
    if(!name||item.os&&!item.os.includes(process.platform)||item.cpu&&!item.cpu.includes(process.arch))continue
    assert.match(item.resolved,/^https:\/\/registry\.npmjs\.org\//)
    assert.match(item.integrity,/^sha512-[a-zA-Z0-9+/]{86}==$/)
    const id=Buffer.from(item.integrity.slice(7),'base64').toString('hex')
    if(ids.has(id))continue
    const part=join('_cacache/content-v2/sha512',id.slice(0,2),id.slice(2,4),id.slice(4))
    const input=name===packageKey?resolve(values.from):join(checkout,'.work/npm',part)
    assert.equal(createHash('sha512').update(readFileSync(input)).digest('hex'),id,name)
    const file=join(cache,part)
    mkdirSync(dirname(file),{recursive:true})
    copy(input,file)
    ids.add(id)
  }
  return ids.size
}

function cleanInstall(version,expected){
  const file=join(app,'package-lock.json')
  assert.equal(digest(file),expected)
  npm('ci','--offline','--include=dev','--include=optional','--ignore-scripts')
  assert.equal(digest(file),expected)
  assert.equal(cli('--version'),version)
  assert.equal(digest(join(app,'package.json')),version===report.previous?report.source:report.upgradeSource)
  assert.equal(json(join(app,packageKey,'package.json')).version,version)
  npm('run','check')
  console.log('Clean install and type check',version)
}

function inventory(){
  const {id,assets:files}=json(join(build,'manifest.json'))
  const chunks={}
  for(const asset of files){
    if(asset.kind!=='asset')continue
    const file=join(build,asset.file),bytes=readFileSync(file)
    if(assets.has(asset.path))assert.deepEqual(assets.get(asset.path),{type:asset.type,bytes})
    assets.set(asset.path,{type:asset.type,bytes})
    chunks[asset.path]=digest(file)
  }
  assert.ok(Object.keys(chunks).some(path=>path.endsWith('.js')))
  return {id,chunks}
}

function baseline(){
  assert.equal(digest(join(app,'package.json')),report.source)
  cleanInstall(report.previous,report.lock)
  npm('run','build')
  return inventory()
}

async function upgrade(){
  const vendor=join(app,'vendor')
  mkdirSync(vendor)
  checked(stage,release.framework)
  writeFileSync(join(vendor,runtime.filename),checked(stage,runtime),{flag:'wx'})
  const spec=report.current
  const mirror=await localRegistry(stage,home,app,{installedPeers:true})
  const sdkPath='/vessel-react/-/'+release.framework.filename
  try{
    await promisify(execFile)('npm',['install','--ignore-scripts','--save-exact','vessel-react@'+spec],{
      cwd:app,timeout:90000,env:{...env,...mirror.env,npm_config_offline:'false'}
    })
    assert.deepEqual(mirror.downloads,[{path:sdkPath,bytes:release.framework.size}])
    report.downloads=mirror.downloads
  }finally{
    mirror.registry.close()
    mirror.registry.closeAllConnections()
  }
  const manifest=json(join(app,'package.json'))
  assert.deepEqual(manifest,{...original,dependencies:{...original.dependencies,'vessel-react':spec}})
  const pins=json(join(app,'package-lock.json')).packages
  assert.equal(pins[''].dependencies['vessel-react'],spec)
  assert.equal(pins[packageKey].resolved,mirror.env.npm_config_registry+sdkPath)
  assert.equal(pins[packageKey].integrity,release.framework.integrity)
  assert.equal(pins[packageKey].version,report.current)
  const versions=pkgs=>Object.fromEntries(Object.entries(pkgs)
    .filter(([name])=>name&&name!==packageKey)
    .map(([name,p])=>[name,[p.version,p.integrity]]))
  assert.deepEqual(versions(pins),versions(lock.packages),'The SDK upgrade changed unrelated pins')
  report.unchangedDependencies=Object.keys(versions(pins)).length
  report.upgradeSource=digest(join(app,'package.json'))
  report.upgradeLock=digest(join(app,'package-lock.json'))
  // Record the actual lock and a second fingerprint that accounts only
  // for the registry's ephemeral port. The real lock stays untouched.
  const pinned=json(join(app,'package-lock.json'))
  pinned.packages[packageKey].resolved=sdkPath
  report.portableLock=createHash('sha256').update(JSON.stringify(pinned)).digest('hex')
  assert.notEqual(report.upgradeLock,report.lock)
  // The previous build remains in place until the replacement is ready.
  const previous=digest(join(build,'manifest.json'))
  cleanInstall(report.current,report.upgradeLock)
  const fit=JSON.parse(cli('check','--standalone','--json'))
  assert.equal(fit.state,'linked')
  assert.equal(fit.version,report.current)
  assert.equal(digest(join(build,'manifest.json')),previous)
  npm('run','build','--','--standalone','--offline','--no-prerender')
  const packaged=inventory()
  assert.notEqual(packaged.id,report.regular.id)
  mkdirSync(alone)
  const file=join(alone,original.name)
  copy(join(app,'dist',original.name),file)
  const info=JSON.parse(cli('verify',file,'--json'))
  assert.equal(info.verified,true)
  assert.equal(info.version,report.current)
  assert.equal(info.runtime,runtime.version)
  assert.equal(info.hostSha256,runtime.hostSha256)
  assert.equal(info.target,target)
  assert.equal(info.prerenderDisabled,true)
  assert.equal(info.prerendered,0)
  assert.equal(info.sha256,digest(file))
  assert.equal(info.build,packaged.id)
  report.executable=info
  report.packaged=packaged
  // The old app must install again from its original lock with the
  // private tarball, runtime cache and all generated files gone.
  for(const dir of [vendor,join(app,'dist'),join(app,'.vessel'),env.VESSEL_RUNTIME_CACHE])
    rmSync(dir,{recursive:true,force:true})
  for(const name of ['package.json','package-lock.json'])copyFileSync(join(site,name),join(app,name))
  const restored=baseline()
  assert.deepEqual(restored,report.regular,'Rollback changed the original client build')
  assert.deepEqual(readdirSync(alone),[original.name])
  assert.equal(digest(file),info.sha256)
  return file
}

async function throughTab(front,a,b,browser,js){
  const page=await browser.newPage({javaScriptEnabled:js,serviceWorkers:'block',ignoreHTTPSErrors:true,
    viewport:{width:1280,height:870},reducedMotion:'reduce'})
  const errors=watchErrors(page),requests=[],external=[]
  const origin=front.origin
  page.setDefaultTimeout(15000)
  try{
    await page.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin===origin||url.protocol==='data:')return route.continue()
      external.push(url.origin+url.pathname)
      return route.abort()
    })
    page.on('response',response=>{
      const url=new URL(response.url())
      if(url.origin!==origin)return
      const headers=response.headers()
      requests.push({path:url.pathname,status:response.status(),instance:headers['x-trial-replica'],
        engine:headers['x-bless-engine'],document:response.request().isNavigationRequest()})
    })
    const trail=[]
    for(const [path,server] of [['/start',a],['/data',b],['/routing',a]]){
      front.route(server)
      const before=requests.length
      if(!before)await page.goto(origin+path)
      else await page.locator('aside a[href="'+path+'"]').click()
      await page.waitForURL(origin+path)
      await page.locator('aside a[aria-current="page"][href="'+path+'"]').waitFor()
      if(js)await page.locator('html[data-bless-ready=true]').waitFor({state:'attached'})
      // Firefox suspends page promises when scripting is disabled. Keep
      // the deadline in the controller and inspect only synchronous state.
      await eventually(async()=>page.evaluate(()=>document.fonts.status==='loaded'&&
        [...document.fonts].every(face=>face.status!=='error')),8500)
      assert.ok((await page.locator('main').first().innerText()).trim())
      const label=await page.locator('aside a[aria-current="page"]').innerText()
      assert.equal(label,{'/start':'Quick start','/data':'Data & forms','/routing':'Routing'}[path])
      assert.equal(await page.locator('html[data-bless-ready=true]').count(),Number(js))
      const replies=requests.slice(before).filter(r=>r.path===path&&r.status===200)
      assert.ok(replies.length,'Expected a fresh response to '+path)
      for(const reply of replies){
        assert.equal(reply.instance,server.instance)
        assert.equal(reply.engine,server.engine)
      }
      if(!js)assert.ok(replies.every(r=>r.document),'A no-script link needs an HTML response')
      trail.push(...replies)
      console.log('Checked',js?'interactive':'HTML',path,server.engine)
    }
    assert.deepEqual(errors,[])
    assert.deepEqual(external,[])
    assert.deepEqual(requests.filter(r=>r.status>=400),[])
    return {js,trail}
  }finally{await page.close()}
}

async function run(file){
  const protocols={}
  const front=await proxy(certificate(home),assets,{observe(req){
    const key='http'+req.httpVersionMajor
    protocols[key]=(protocols[key]??0)+1
  }})
  const setting={VESSEL_ORIGIN:front.origin}
  let a,b,browser
  try{
    a={...await serve(app,{bin,env:{...env,...setting}}),instance:'previous',engine:'blood',build:report.regular.id}
    b={...await launch(file,{cwd:alone,env:setting,args:['--host','127.0.0.1','--port','0']}),
      instance:'candidate',engine:'standalone',build:report.packaged.id}
    const checks=[]
    async function read(server,path){
      const html=await front.send(path,{headers:{accept:'text/html'}})
      assert.equal(html.status,200)
      assert.equal(html.instance,server.instance)
      assert.equal(html.headers['x-bless-engine'],server.engine)
      assert.match(html.body,/<title>[^<]+<\/title>/)
      assert.equal(html.headers['set-cookie'],undefined)
      checks.push({path,instance:html.instance,engine:server.engine,type:'html'})
    }
    front.route(a,b)
    for(const path of ['/start','/data','/routing']){
      await read(a,path)
      await read(b,path)
    }
    for(const server of [a,b,a]){
      front.route(server)
      for(const path of ['/start','/data','/routing']){
        const page=await front.send(path,{headers:{accept:'application/vnd.vessel+json'}})
        assert.equal(page.status,200)
        assert.equal(page.instance,server.instance)
        assert.equal(page.headers['x-bless-engine'],server.engine)
        assert.equal(JSON.parse(page.body).build,server.build)
        checks.push({path,instance:page.instance,engine:server.engine,type:'data'})
      }
    }
    report.checks=checks
    if(values.browser){
      browser=await testBrowser()
      const visits=[]
      for(const js of [true,false])visits.push(await throughTab(front,a,b,browser,js))
      report.browser={name:process.env.VESSEL_TEST_BROWSER??'chrome',version:browser.version(),visits}
    }
    front.route(a)
    await b.stop()
    b=undefined
    await read(a,'/start')
    await eventually(()=>front.inflight===0&&front.stats.completed===front.stats.requests)
    assert.equal(front.stats.incomplete,0)
    assert.equal(front.stats.wrongEngine,0)
    assert.equal(front.stats.failed,0)
    assert.deepEqual(front.stats.engines,front.stats.routed)
    assert.deepEqual(protocols,{http2:front.stats.requests})
    assert.equal(front.stats.posts,0)
    if(values.browser)assert.ok(front.stats.assets>0)
    report.proxy=front.stats
    report.protocols=protocols
  }finally{
    try{await browser?.close()}finally{
      try{await front.close()}finally{
        try{await b?.stop()}finally{await a?.stop()}
      }
    }
  }
}

try{
  mkdirSync(app)
  for(const file of ['app','lib','public','tsconfig.json','package.json','package-lock.json'])
    cpSync(join(site,file),join(app,file),{recursive:true})
  report.npm=npm('--version')
  report.cacheInputs=lockedInputs()
  report.regular=baseline()
  const file=await upgrade()
  await run(file)
  assert.equal(digest(join(site,'package-lock.json')),report.lock)
  assert.equal(digest(join(site,'package.json')),report.source)
  assert.equal(digest(receipt),report.receipt)
  assert.equal(digest(join(app,'package-lock.json')),report.lock)
  assert.equal(digest(file),report.executable.sha256)
  if(destination){
    copy(file,destination)
    assert.equal(digest(destination),report.executable.sha256)
  }
  writeFileSync(values.output,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  console.log('Verified local registry upgrade and offline rollback',report.previous,report.current,
    report.unchangedDependencies,'other pins unchanged,',report.proxy.requests,'HTTP/2 requests')
}finally{rmSync(home,{recursive:true,force:true})}
