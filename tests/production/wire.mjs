// Verify cold visits on the published and candidate runtimes. Reuse the
// same three pages and the same public explanation as the delivery demo.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { createDemo } from '../../examples/delivery/create.mjs'
import { launch } from '../../standalone/tests/service.mjs'
import { deliveryRoutes } from '../delivery-routes.mjs'
import { testBrowser } from '../release-browser.mjs'
import { build, command, digest, json, root, serve, watchErrors } from '../support.mjs'
import { testSDK, websiteSDK } from '../test-sdk.mjs'
import { engines, verifyWire } from './audit.mjs'

const {values:{from,output}}=parseArgs({options:{from:{type:'string'},output:{type:'string'}}})
assert.ok(from&&output&&!existsSync(output),'Pass --from and a fresh --output file')
const target=process.platform+'-'+process.arch
const home=mkdtempSync(join(root,'.work/delivery-compare-'))

function pack(name,sdk){
  const dir=join(home,name),app=join(dir,'listening-shelf'),run=join(dir,'run')
  mkdirSync(run,{recursive:true})
  const env={PATH:process.env.PATH,HOME:dir,CI:'true',NODE_ENV:'production',SHELF_DB:join(dir,'shelf.sqlite'),
    VESSEL_RUNTIME_CACHE:join(dir,'cache'),npm_config_offline:'true'}
  createDemo(app,'vessel-react')
  const bin=testSDK(app,{...sdk,target})
  const {manifest}=sdk,runtime=manifest.runtimes[target]
  const raw=execFileSync('tar',['-xOzf',join(app,'vendor',runtime.filename),'package/runtime/host.json'])
  assert.equal(createHash('sha256').update(raw).digest('hex'),runtime.descriptor)
  const host=JSON.parse(raw)
  assert.equal(host.target,target)
  assert.equal(host.version,runtime.version)
  command(app,['build','--standalone','--offline'],env,bin)
  const work=join(app,'.vessel/build')
  const meta=json(join(work,'standalone.json'))
  const embedded=json(join(work,'manifest.json'))
  const exe=join(run,'listening-shelf')
  assert.equal(meta.version,manifest.version)
  assert.equal(meta.hostSha256,host.sha256)
  assert.equal(meta.build,embedded.id)
  assert.equal(meta.output,'dist/listening-shelf')
  renameSync(join(app,meta.output),exe)
  assert.deepEqual(readdirSync(run),['listening-shelf'])
  assert.equal(digest(exe),meta.sha256)
  const verified=name==='B'?JSON.parse(command(app,['verify',exe,'--target',target,'--json'],env,bin)):undefined
  if(verified){
    assert.equal(verified.sha256,meta.sha256)
    assert.equal(verified.prerendered,1)
    assert.equal(verified.prerenderDisabled,false)
  }
  rmSync(join(app,'vendor',runtime.filename))
  rmSync(join(dir,'cache'),{recursive:true,force:true})
  const routes=deliveryRoutes(app,bin,embedded,env)
  build(app,env,bin)
  const regular=json(join(work,'manifest.json'))
  assert.deepEqual(regular.prerendered.map(row=>row.path),['/tempo'])
  assert.deepEqual(deliveryRoutes(app,bin,regular,env),routes)
  assert.deepEqual(embedded.assets.filter(a=>a.kind==='asset'),regular.assets.filter(a=>a.kind==='asset'))
  for(const route of Object.values(routes)){
    route.raw=Object.fromEntries(Object.keys(route.scripts).map(path=>{
      const asset=regular.assets.find(a=>a.path===path)
      return [path,asset.bytes]
    }))
  }
  const info={...(verified && {verified}),executableBytes:meta.bytes,version:manifest.version,sdk:manifest.framework.integrity,host:host.sha256,runtime,
    id:regular.id,embeddedId:meta.build,executable:meta.sha256,js:meta.js,routes}
  return {info,run,exe,app,env,bin}
}

async function visit(chrome,server,path,expected,js){
  // Each visit uses a fresh context. A prior page cannot populate the HTTP
  // cache or seed the user's SQLite session.
  const page=await chrome.newPage({javaScriptEnabled:js})
  page.setDefaultTimeout(8500)
  const errors=watchErrors(page),requests=[],responses=[],blocked=[],scriptResponses=[]
  page.on('request',req=>{
    if(new URL(req.url()).origin!==server.url)errors.push('Unexpected origin')
    requests.push(req.method())
  })
  page.on('response',res=>{
    responses.push(res.status())
    const file=new URL(res.url()).pathname
    if(file.endsWith('.js')||res.request().resourceType()==='script')scriptResponses.push(file)
  })
  page.on('requestfailed',req=>{
    const path=new URL(req.url()).pathname
    if(!js&&req.method()==='GET'&&req.failure()?.errorText==='csp'&&Object.hasOwn(expected.scripts,path))blocked.push(path)
    else errors.push('Failed request for '+path)
  })
  try{
    const main=await page.goto(server.url+path)
    assert.equal(main.status(),200)
    const {['x-bless-engine']:engine,['x-bless-cache']:cache}=main.headers()
    if(js&&expected.bytes)await page.locator('html[data-bless-ready="true"]').waitFor()
    else assert.equal(await page.locator('html[data-bless-ready]').count(),0)
    const scripts=await page.evaluate(()=>performance.getEntriesByType('resource')
      .filter(entry=>new URL(entry.name).pathname.endsWith('.js'))
      .map(entry=>[new URL(entry.name).pathname,entry.encodedBodySize,entry.decodedBodySize]))
    if(path==='/'){
      assert.equal(await page.locator('script[src], link[rel="modulepreload"]').count(),0)
      await page.getByLabel('Record title').fill('Before sunrise')
      await page.getByRole('button',{name:'Save',exact:true}).click()
      await page.getByText('Before sunrise',{exact:true}).waitFor()
      assert.equal(await page.evaluate(()=>performance.getEntriesByType('resource').filter(
        r=>new URL(r.name).pathname.endsWith('.js')).length),0)
    }else if(path==='/tempo'){
      if(js){
        const tap=page.getByRole('button',{name:'Tap the beat'})
        await tap.click()
        await tap.press('Space')
        assert.match(await page.locator('output').innerText(),/\d+ BPM/)
      }else assert.ok(await page.getByRole('button',{name:'Enable JavaScript to tap'}).isDisabled())
    }else{
      const input=page.getByLabel('Find a saved record')
      await input.fill('blue')
      await page.getByRole('button',{name:'Search',exact:true}).click()
      await page.waitForURL(server.url+'/search?q=blue')
      assert.equal(await input.inputValue(),'blue')
      assert.deepEqual(await page.locator('li').allTextContents(),[])
    }
    await page.waitForLoadState('load')
    assert.deepEqual(errors,[])
    return {path,js,engine,cache,scripts,scriptResponses,blocked,requests,responses}
  }finally{await page.close()}
}

const cliManifest=join(root,'.work/npm-release/manifest.json')
const report={node:process.version,target,builds:{},samples:[]}
let browser
try{
  browser=await testBrowser()
  assert.equal(browser.browserType().name(),'chromium')
  report.browser=browser.version()
  const pins={target}
  for(const name of ['A','B']){
    const sdk=name==='A'?websiteSDK(from,{runtimeTarget:target}):{manifest:json(cliManifest)}
    const {info,app,bin,env,exe,run}=pack(name,sdk)
    report.builds[name]=info
    pins[name==='A'?'previous':'current']={...sdk.manifest,host:info.host}
    for(const engine of engines){
      const server=engine==='blood'?await serve(app,{env,bin}):
        await launch(exe,{cwd:run,env:{SHELF_DB:env.SHELF_DB},workers:2})
      try{
        for(const [path,expected] of Object.entries(info.routes))for(const js of [true,false]){
          const result=await visit(browser,server,path,expected,js)
          assert.equal(result.engine,engine)
          report.samples.push({name,...result})
          console.log(name,engine,path,js,JSON.stringify(result.scripts),result.cache)
        }
      }finally{await server.stop()}
    }
  }
  writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  const summary=verifyWire(report,pins)
  console.log('Browser delivery verified',JSON.stringify(summary))
}finally{
  try{await browser?.close()}finally{rmSync(home,{recursive:true,force:true})}
}
