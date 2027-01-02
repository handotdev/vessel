// Exercise Vessel's own site through the packed SDK. Do not change its pinned
// package-lock, load analytics credentials, publish a static export or follow
// external links. The Linux application and its client use separate images.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {parseArgs} from 'node:util'
import {blog, chapters, posts} from '../../examples/docs/lib/contents.ts'
import {studies} from '../../examples/docs/lib/studies.ts'
import {launch} from '../../standalone/tests/service.mjs'
import {testBrowser} from '../release-browser.mjs'
import {command, digest, eventually, json, root, serve, watchErrors} from '../support.mjs'
import {testSDK} from '../test-sdk.mjs'
import {docker, hosts, image, rootfs} from './rootfs.mjs'

const {values}=parseArgs({options:{
  stage:{type:'string'}, browser:{type:'boolean'}, linux:{type:'boolean'}, output:{type:'string'}
}})
const stage=values.stage?resolve(values.stage):join(root,'.work/npm-release')
const pack=json(join(stage,'manifest.json'))
const local=process.platform+'-'+process.arch
const paths=['/','/example','/listen','/changelog','/benchmarks',blog.path,
  ...posts.map(x=>x.path),...chapters.map(x=>x.path),...studies.map(x=>x.path)]
assert.equal(new Set(paths).size,paths.length)
const redirects={'/docs':'/start','/from-next?source=example':'/migration?source=example#nextjs'}
const report={sdk:pack.framework.integrity,version:pack.version,paths,redirects,targets:[]}
if(values.output)assert.ok(!existsSync(values.output),'Pick a new output file')

// Also run this function in the disconnected Linux client. Compare the
// direct document, data reload, every public file and every client chunk.
async function inspect(url,engine,{paths,redirects,build,assets}){
  const {default:assert}=await import('node:assert/strict')
  const {createHash}=await import('node:crypto')
  const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
  const pages={}
  let requests=0
  async function read(path,status,accept){
    assert.equal(new URL(path,url).origin,url)
    const res=await fetch(url+path,{redirect:'manual',signal:AbortSignal.timeout(12000),
      headers:{accept,'accept-encoding':'identity'}})
    const bytes=Buffer.from(await res.arrayBuffer())
    assert.equal(res.status,status,engine+' '+path+' returned '+res.status)
    assert.equal(res.headers.get('x-bless-engine'),engine,path)
    assert.equal(res.headers.get('set-cookie'),null,path)
    requests++
    return {bytes,headers:res.headers}
  }
  for(const path of paths){
    const document=await read(path,200,'text/html')
    const html=document.bytes.toString()
    assert.match(document.headers.get('content-type'),/^text\/html/)
    const title=html.split('</head>')[0].match(/<title>(.*?)<\/title>/)?.[1]
    assert.ok(title,path)
    assert.match(html,/<div id="bless">/)
    const nav=await read(path,200,'application/vnd.vessel+json')
    const snapshot=JSON.parse(nav.bytes)
    assert.equal(snapshot.build,build)
    if(path==='/')assert.equal(snapshot.data.analytics,null)
    pages[path]={title,html:hash(document.bytes),navigation:hash(nav.bytes)}
    if(path==='/'){
      assert.ok(Buffer.from(html).equals(document.bytes),'Invalid UTF-8')
      const scripts=[...html.matchAll(/<script id="hero-frame">([\s\S]+?)<\/script>/g)]
      assert.equal(scripts.length,1)
      const [{0:tag,1:source}]=scripts
      pages[path].frame=hash(source)
      pages[path].surrounding=hash(html.replace(tag,'<script id="hero-frame"></script>'))
    }
  }
  for(const [path,to] of Object.entries(redirects)){
    const {headers}=await read(path,308,'text/html')
    assert.equal(headers.get('location'),to)
  }
  for(const [path,sha] of Object.entries(assets)){
    const {bytes}=await read(path,200,'*/*')
    assert.equal(hash(bytes),sha,engine+' asset '+path)
  }
  assert.equal(requests,2*paths.length+Object.keys(redirects).length+Object.keys(assets).length)
  return {pages,requests}
}

async function isolatedLinux(target,file,check,input){
  const fs=rootfs(target,file,check.sha256)
  const {imported,flags}=fs
  let id
  try{
    id=docker(['run','-d','--network=none',...flags,'--entrypoint=/shop',imported,
      '--host','127.0.0.1','--port','3000']).trim()
    assert.match(id,/^[a-f0-9]{64}$/)
    await eventually(()=>docker(['logs',id]).includes('READY 3000'),15000)
    const script="console.log(JSON.stringify(await ("+inspect.toString()+")('http://127.0.0.1:3000','standalone',"+
      JSON.stringify(input)+")))"
    const output=docker(['run','--rm','--network=container:'+id,...flags,'-i',image,'node','--input-type=module','-'],script)
    docker(['stop','--timeout','8',id])
    assert.equal(docker(['inspect','--format','{{.State.ExitCode}}',id]).trim(),'0')
    return JSON.parse(output)
  }finally{
    try{if(/^[a-f0-9]{64}$/.test(id))docker(['rm','-f',id])}
    finally{fs.close()}
  }
}

// The site serializes its first paint function with Function#toString.
// The embedded server minifies it. Keep both original hashes, require every
// byte around that single script to match, then compare its rendered pixels
// in the same browser before the first external JS bundle can run.
function comparable({pages,requests}){
  const {html,frame,...home}=pages['/']
  assert.ok(html&&frame)
  return {pages:{...pages,'/':home},requests}
}

async function firstPaint(browser,standalone,regular){
  const frames=[]
  for(const view of [['dark',1280,848,1],['light',390,844,2]]){
    // Separate Firefox profiles produced different canvas bytes even for
    // the same script and page. Compare both responses in one tab.
    const [theme,width,height,scale]=view
    const page=await browser.newPage({serviceWorkers:'block',viewport:{width,height},deviceScaleFactor:scale})
    try{
      const errors=watchErrors(page)
      await page.addInitScript(theme=>localStorage.setItem('bless-theme',theme),theme)
      // In a fresh WebKit tab, the identical drawing function varied by
      // one intensity level in one channel on a repeated visit. Record the
      // repeatability of the same server separately. Require exact pixel
      // equality in both directions for the cross-server comparison.
      let cold
      if(browser.browserType().name()==='webkit'){
        const a=await draw(page,view,standalone)
        const first=await rawPixels(page,a)
        const b=await draw(page,view,standalone)
        const second=await rawPixels(page,b)
        assert.deepEqual(a.canvas,b.canvas)
        const differences=[]
        if(!first.equals(second)){
          for(let i=0;i<first.length;i++){
            if(first[i]===second[i])continue
            assert.equal(differences.length,0,'Unexpected WebKit repeatability difference')
            assert.equal(Math.abs(first[i]-second[i]),1)
            differences.push({index:i,first:first[i],repeat:second[i]})
          }
        }
        cold={first:a.rgbaSha256,repeat:b.rgbaSha256,differences}
      }
      const frame=await draw(page,view,regular)
      assert.deepEqual(await draw(page,view,standalone),frame,'Different first paint')
      if(cold)assert.equal(cold.repeat,frame.rgbaSha256,'Different first paint after the control')
      assert.deepEqual(errors,[])
      frames.push({...frame,cold})
    }finally{await page.close()}
  }
  return frames
}

async function rawPixels(page,frame){
  const encoded=await page.locator('canvas.hero').evaluate(canvas=>{
    const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data
    const chunks=[]
    for(let i=0;i<pixels.length;i+=16384)chunks.push(String.fromCharCode(...pixels.subarray(i,i+16384)))
    return btoa(chunks.join(''))
  })
  const bytes=Buffer.from(encoded,'base64')
  assert.equal(bytes.length,frame.canvas[0]*frame.canvas[1]*4)
  assert.equal(createHash('sha256').update(bytes).digest('hex'),frame.rgbaSha256)
  return bytes
}

async function draw(page,[theme,width,height,scale],{url,engine,source}){
  const external=[]
  let intercepted=0
  try{
    page.setDefaultTimeout(10000)
    await page.route('**/*',route=>{
      const request=route.request(),u=new URL(request.url())
      if(u.origin!==url&&u.protocol!=='data:'){
        external.push(u.origin+u.pathname)
        return route.abort()
      }
      if(request.resourceType()==='script'){
        intercepted++
        return route.fulfill({status:200,contentType:'text/javascript',body:''})
      }
      return route.continue()
    })
    const response=await page.goto(url+'/')
    assert.equal(response.status(),200)
    assert.equal(response.headers()['x-bless-engine'],engine)
    assert.ok(intercepted>0)
    assert.equal(await page.locator('html[data-bless-ready=true]').count(),0)
    assert.equal(await page.locator('html.light').count(),theme==='light'?1:0)
    assert.equal(createHash('sha256').update(await page.locator('#hero-frame').textContent()).digest('hex'),source)
    const frame=await page.locator('canvas.hero').evaluate(async canvas=>{
      const {width,height}=canvas
      const pixels=canvas.getContext('2d').getImageData(0,0,width,height).data
      const colors=new Set()
      for(let i=0;i<pixels.length&&colors.size<100;i+=4){
        if(pixels[i+3])colors.add((pixels[i]<<16)|(pixels[i+1]<<8)|pixels[i+2])
      }
      const hash=await crypto.subtle.digest('SHA-256',pixels)
      return {width,height,colors:colors.size,hash:Array.from(new Uint8Array(hash))}
    })
    assert.ok(frame.width>0&&frame.height>0)
    assert.equal(frame.colors,100,'First frame was missing or flat')
    assert.equal(frame.hash.length,32)
    assert.deepEqual(external,[])
    return {theme,width,height,scale,canvas:[frame.width,frame.height],
      rgbaSha256:Buffer.from(frame.hash).toString('hex')}
  }finally{await page.unroute('**/*')}
}

async function visits(browser,url,engine){
  const rows=[]
  for(const enabled of [true,false]){
    const page=await browser.newPage({javaScriptEnabled:enabled,serviceWorkers:'block',
      viewport:enabled?{width:1280,height:848}:{width:390,height:844}})
    const errors=watchErrors(page),external=[],bad=[]
    try{
      page.setDefaultTimeout(10000)
      await page.route('**/*',route=>{
        const u=new URL(route.request().url())
        if(u.origin===url||u.protocol==='data:')return route.continue()
        external.push(u.origin+u.pathname)
        return route.abort()
      })
      page.on('response',r=>{if(r.status()>=400)bad.push([r.url(),r.status()])})
      for(const path of paths){
        const response=await page.goto(url+path)
        assert.equal(response.status(),200,path)
        assert.equal(response.headers()['x-bless-engine'],engine)
        if(enabled)await page.locator('html[data-bless-ready=true]').waitFor({state:'attached'})
        assert.equal(await page.locator('head title').count(),1,path)
        assert.ok(await page.title())
        assert.ok((await page.locator('main').first().innerText()).trim(),path)
        if(enabled&&path==='/example'){
          const buttons=page.locator('button[aria-pressed]')
          await buttons.nth(1).click()
          assert.equal(await buttons.nth(1).getAttribute('aria-pressed'),'true')
          assert.equal(await buttons.nth(0).getAttribute('aria-pressed'),'false')
        }
        if(enabled&&path==='/benchmarks'){
          // A bare URL must not look up an empty id. Firefox reports a
          // warning for that call. A real fragment must still open the panel.
          const panel=page.locator('details#cloud')
          assert.equal(await panel.getAttribute('open'),null)
          await page.evaluate(()=>{location.hash='cloud'})
          await page.locator('details#cloud[open]').waitFor()
          await page.evaluate(()=>{
            window.addEventListener('hashchange',()=>{window.clearedHash=location.hash},{once:true})
            location.hash=''
          })
          await page.waitForFunction(()=>window.clearedHash==='')
          assert.equal(new URL(page.url()).pathname,path)
        }
        rows.push({enabled,path,title:await page.title()})
      }
      assert.deepEqual(external,[])
      assert.deepEqual(bad,[])
      assert.deepEqual(errors,[])
    }finally{await page.close()}
  }
  return rows
}

async function run(target,browser){
  const home=mkdtempSync(join(root,'.work/site-'))
  const alone=mkdtempSync(join(tmpdir(),'vessel-site-'))
  try{
    const cwd=join(home,'vessel-site')
    const bin=testSDK(cwd,{stage,target})
    for(const file of ['app','lib','public','tsconfig.json'])
      cpSync(join(root,'examples/docs',file),join(cwd,file),{recursive:true})
    const env={HOME:home,PATH:process.env.PATH,VESSEL_RUNTIME_CACHE:join(home,'cache'),
      CI:'true',npm_config_offline:'true',npm_config_registry:'http://127.0.0.1:1'}
    const cli=(...args)=>command(cwd,args,env,bin)
    const fit=JSON.parse(cli('check','--standalone','--json'))
    assert.equal(fit.state,'linked')
    assert.equal(fit.version,pack.version)
    cli('build','--standalone','--offline','--no-prerender','--target',target)
    const folder=join(cwd,'.vessel/build')
    const info=json(join(folder,'standalone.json'))
    const file=join(alone,'vessel-site')
    copyFileSync(join(cwd,info.output),file)
    const check=JSON.parse(cli('verify',file,'--json'))
    assert.equal(check.verified,true)
    assert.equal(check.version,pack.version)
    assert.equal(check.target,target)
    assert.equal(check.hostSha256,hosts[target].sha256)
    assert.equal(check.runtime,pack.runtimes[target].version)
    assert.equal(check.prerenderDisabled,true)
    assert.equal(check.prerendered,0)
    assert.equal(check.sha256,digest(file))
    assert.deepEqual(readdirSync(alone),['vessel-site'])
    const inventory=()=>{
      const m=json(join(folder,'manifest.json'))
      const assets=Object.fromEntries(m.assets.map(a=>[a.path,digest(join(folder,a.file))]))
      assert.equal(Object.keys(assets).length,m.assets.length)
      assert.ok(m.assets.some(a=>a.kind==='asset'&&a.path.endsWith('.js')))
      assert.ok(m.assets.some(a=>a.kind==='public'&&a.path==='/favicon.ico'))
      return {paths,redirects,build:m.id,assets}
    }
    const input=inventory()
    assert.equal(input.build,check.build)
    const result={target,check,routes:fit.routes,assets:input.assets}
    if(target!==local){
      result.executable=await isolatedLinux(target,file,check,input)
      result.image=image
    }else{
      const server=await launch(file,{cwd:alone,args:['--host','127.0.0.1','--port','0']})
      try{
        result.executable=await inspect(server.url,'standalone',input)
        cli('build')
        const ordinary=inventory()
        assert.deepEqual(ordinary,input,'The two builds have different client outputs')
        const regular=await serve(cwd,{env,bin})
        try{
          result.default=await inspect(regular.url,'blood',ordinary)
          assert.deepEqual(comparable(result.default),comparable(result.executable),'Different website responses')
          if(browser){
            result.frames=await firstPaint(browser,
              {url:server.url,engine:'standalone',source:result.executable.pages['/'].frame},
              {url:regular.url,engine:'blood',source:result.default.pages['/'].frame})
            result.visits=await visits(browser,server.url,'standalone')
            assert.deepEqual(await visits(browser,regular.url,'blood'),result.visits)
          }
        }finally{await regular.stop()}
      }finally{await server.stop()}
    }
    if(report.targets.length){
      assert.deepEqual(result.assets,report.targets[0].assets)
      assert.deepEqual(result.executable,report.targets[0].executable)
    }
    report.targets.push(result)
    console.log(target,check.sha256,paths.length,'documents and data responses,',
      Object.keys(input.assets).length,'assets,',Object.keys(redirects).length,'redirects,',
      result.executable.requests,'HTTP checks per engine')
  }finally{
    rmSync(alone,{recursive:true,force:true})
    rmSync(home,{recursive:true,force:true})
  }
}

mkdirSync(join(root,'.work'),{recursive:true})
let browser
try{
  if(values.browser){
    browser=await testBrowser()
    report.browser={name:process.env.VESSEL_TEST_BROWSER??'chrome',version:browser.version()}
  }
  await run(local,browser)
}finally{await browser?.close()}
if(values.linux)for(const target of ['linux-arm64','linux-x64'])if(target!==local)await run(target)
if(values.output)writeFileSync(values.output,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
console.log('Verified the local site without changing its SDK lock or making any deployment.')
