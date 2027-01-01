// Exercise the original portable app against the current npm SDK and its own
// runtime archive. The legacy generator and its recorded hosts are not used.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseArgs } from 'node:util'
import { launch } from '../standalone/tests/service.mjs'
import { command, digest, json, root, serve, text, watchErrors } from './support.mjs'
import { testSDK } from './test-sdk.mjs'

const { values } = parseArgs({ options:{
  fetch:{type:'boolean'}, browser:{type:'boolean'},
  output:{type:'string'}
} })
if (values.output) assert(!existsSync(values.output), 'Choose a fresh report path')
const fixture = join(root,'standalone/production/portable')
const lock = join(fixture,'dependencies.json')
const packages = json(lock).packages
const { dependencies } = packages['']
assert.equal(Object.keys(dependencies).length,14)
const target = process.platform+'-'+process.arch
const stage = join(root,'.work/npm-release')
const source = {manifest:json(join(stage,'manifest.json'))}
const { version, framework, runtimes } = source.manifest
const pin = runtimes[target]
assert.match(pin.descriptor,/^[a-f0-9]{64}$/)
const results = { version, target, runtime:pin.version, sdk:framework.integrity, host:pin.integrity,
  node:process.version, lock:digest(lock), dependencies, engines:{} }
const expected = { name:'Blue Hour', slug:'blue-hour', format:'audio/mpeg', bytes:1536,
  date:'2025-06-01', cookie:'Été', decoded:'Vessel · 雪 🎧' }
const privateText = /PORTABLE_SERVER_ONLY_9B71|node:(?:assert|buffer|events|util)|\.server\.ts|vessel-ecosystem-/
const ids = new Set()

function install(app,env) {
  // Keep the dependency download separate from running app code. Only
  // allow the registry entries in the existing SHA-512 locked fixture.
  for (const [name,item] of Object.entries(packages)) {
    if (!name) continue
    assert.match(name,/^node_modules\/(?:@[a-z0-9-]+\/)?[a-z0-9-]+$/)
    assert.match(item.resolved,/^https:\/\/registry\.npmjs\.org\/[a-z0-9@/._-]+\.tgz$/)
    assert.match(item.integrity,/^sha512-[a-zA-Z0-9+/]{86}==$/)
  }
  mkdirSync(app)
  const file = join(app,'package.json')
  writeFileSync(file,JSON.stringify(packages['']))
  copyFileSync(lock,join(app,'package-lock.json'))
  execFileSync('npm',['ci',values.fetch?'--prefer-offline':'--offline','--ignore-scripts','--no-audit','--no-fund'],{
    cwd:app,env:{...env,npm_config_offline:values.fetch?'false':'true'},timeout:120000
  })
  assert.equal(digest(join(app,'package-lock.json')),results.lock)
  for (const [name,entry] of Object.entries(packages)) {
    if (name) assert.equal(json(join(app,name,'package.json')).version,entry.version,name)
  }
  const bin = testSDK(app,source)
  const installed = json(join(app,'node_modules/vessel-react/bin/runtimes.json'))[target]
  assert.equal(installed.integrity,pin.integrity)
  assert.equal(installed.filename,pin.filename)
  assert.equal(installed.version,pin.version)
  assert.equal(installed.descriptor,pin.descriptor)
  const descriptor = execFileSync('tar',['-xOzf',join(app,'vendor',pin.filename),'package/runtime/host.json'])
  assert.equal(createHash('sha256').update(descriptor).digest('hex'),pin.descriptor)
  const host = JSON.parse(descriptor)
  assert.equal(host.version,pin.version)
  assert.equal(host.target,target)
  assert.match(host.sha256,/^[a-f0-9]{64}$/)
  if (installed.hostSha256) assert.equal(host.sha256,installed.hostSha256)
  if (pin.hostSha256) assert.equal(host.sha256,pin.hostSha256)
  results.hostSha256 = host.sha256
  writeFileSync(file,JSON.stringify({...json(file), dependencies,devDependencies:packages[''].devDependencies}))
  copyFileSync(join(root,'tests/fixture/tsconfig.json'),join(app,'tsconfig.json'))
  results.files = {}
  for (const name of ['app/page.tsx','app/api/catalog/route.ts','lib/catalog.server.ts']) {
    const dest = join(app,name)
    mkdirSync(dirname(dest),{recursive:true})
    const content = text(join(fixture,name)).replace("from 'vesseljs'","from 'vessel-react'")
    writeFileSync(dest,content)
    results.files[name] = digest(dest)
  }
  return bin
}

function compare({id,...data}) {
  assert.deepEqual(data,expected)
  assert.match(id,/^[\w-]{21}$/)
  assert(!ids.has(id),'A request reused an earlier catalog ID')
  ids.add(id)
}

async function click(browser,server) {
  const page = await browser.newPage()
  const errors = watchErrors(page)
  const scripts = []
  try {
    await page.route('**/*',r=>{
      if (r.request().url().startsWith(server.url+'/')) return r.continue()
      errors.push('Unexpected external request')
      return r.abort()
    })
    page.on('response',r=>{
      if (r.status()>=400) errors.push('HTTP '+r.status())
      if (r.request().resourceType()==='script') scripts.push(r)
    })
    const response = await page.goto(server.url+'/')
    assert.equal(response.status(),200)
    assert.doesNotMatch(await response.text(),privateText)
    await page.waitForSelector('html[data-bless-ready=true]',{timeout:5000})
    for (let i=0;i<2;i++) await page.getByRole('button',{name:'Plays '+i}).click({timeout:3000})
    assert.equal(await page.locator('button').innerText(),'Plays 2')
    assert(scripts.length>0)
    for (const script of scripts) assert.doesNotMatch(await script.text(),privateText)
    assert.deepEqual(errors,[])
    return {scripts:scripts.length,clicks:2}
  } finally { await page.close() }
}

async function exercise(engine,server,browser) {
  try {
    const first = ids.size
    const get = async(path,accept)=>{
      const reply = await server.get(path,{headers:{accept}})
      assert.equal(reply.status,200,server.logs().slice(-1100))
      assert.equal(reply.headers.get('x-bless-engine'),engine)
      const body = await reply.text()
      assert.doesNotMatch(body,privateText)
      if (accept==='text/html') {
        assert.match(reply.headers.get('content-type'),/text\/html/)
        assert.match(body,/<h1>Blue Hour<\/h1>/)
        const state = body.match(/<script id="__bless" type="application\/json">(.+?)<\/script>/s)
        assert(state)
        compare(JSON.parse(state[1]).data)
      } else {
        assert.match(reply.headers.get('content-type'),/application\/json/)
        const payload = JSON.parse(body)
        compare(path==='/' ? payload.data : payload)
      }
    }
    await get('/','text/html')
    for (let i=0;i<8;i++) await Promise.all(Array.from({length:16},(_,j)=>
      j%2===0 ? get('/api/catalog','application/json') : get('/','application/vnd.vessel+json')))
    assert.equal(ids.size-first,129)
    const ui = browser && await click(browser,server)
    assert.doesNotMatch(server.logs(),/PORTABLE_SERVER_ONLY_9B71|Unhandled|failed/)
    results.engines[engine] = {html:1,api:64,navigation:64,...(ui && {ui})}
    console.log(engine,ids.size-first,'verified catalog responses')
  } finally { await server.stop() }
}

mkdirSync(join(root,'.work'),{recursive:true})
const home = mkdtempSync(join(root,'.work/vessel-ecosystem-'))
const app = join(home,'catalog')
const cache = join(home,'cache')
const env = {PATH:process.env.PATH,CI:'true',HOME:home,LANG:'en_US.UTF-8',VESSEL_RUNTIME_CACHE:cache,
  npm_config_cache:join(root,'.work/npm'),npm_config_offline:'true',npm_config_registry:'https://registry.npmjs.org/',
  npm_config_userconfig:'/dev/null',npm_config_globalconfig:join(home,'empty-npmrc'),
  npm_config_ignore_scripts:'true',npm_config_update_notifier:'false'}
let browser,clean
try {
  const bin = install(app,env)
  const run = (...args)=>command(app,args,env,bin)
  const build = join(app,'.vessel/build')
  run('build')
  assert(!existsSync(cache))
  if (values.browser) {
    const { openBrowser } = await import('../bench/browser.mjs')
    browser = await openBrowser()
  }
  for (const engine of ['blood','node']) await exercise(engine,await serve(app,{bin,engine,env}),browser)
  run('build','--standalone','--offline')
  const report = json(join(build,'standalone.json'))
  assert.equal(report.version,version)
  assert.equal(report.hostSha256,results.hostSha256)
  assert.equal(report.target,target)
  const binary = join(app,report.output)
  assert.equal(digest(binary),report.sha256)
  assert.equal(statSync(binary).size,report.bytes)
  results.executable = {sha256:report.sha256,hostSha256:report.hostSha256,bytes:report.bytes}
  clean = mkdtempSync(join(tmpdir(),'vessel-catalog-'))
  const copy = join(clean,'catalog')
  copyFileSync(binary,copy)
  assert.equal(digest(copy),report.sha256)
  const info = JSON.parse(execFileSync(copy,['--inspect'],{cwd:clean,env:{PATH:'/absent'},timeout:12000}))
  assert.equal(info.target,target)
  assert.equal(info.version,version)
  const linked = Object.fromEntries(info.packages.map(item=>[item.name,item.version]))
  for (const [name,ver] of Object.entries(dependencies)) assert.equal(linked[name],ver,name)
  results.linked = linked
  // No relative project paths or inherited package search path at startup.
  renameSync(app,join(home,'retired'))
  renameSync(cache,join(home,'retired-runtime'))
  assert.deepEqual(readdirSync(clean),['catalog'])
  await exercise('standalone',await launch(copy,{cwd:clean,workers:4}),browser)
  assert.deepEqual(readdirSync(clean),['catalog'])
  assert.equal(ids.size,387)
  results.verified = ids.size
  if (values.output) writeFileSync(values.output,JSON.stringify(results,null,2)+'\n',{flag:'wx'})
  console.log(version,pin.version,ids.size,'distinct request IDs with',Object.keys(dependencies).length,'packages')
} finally {
  try { await browser?.close() } finally {
    if (clean) rmSync(clean,{recursive:true,force:true})
    rmSync(home,{recursive:true,force:true})
  }
}
