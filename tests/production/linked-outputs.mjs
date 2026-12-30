// Compare trusted local release archives without launching either server.
// Intended for CLI and developer tooling fixes that should leave apps alone.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createShop} from '../../examples/shop-actions/create.mjs'
import {command,digest,json,root,text} from '../support.mjs'
import {checked} from '../test-sdk.mjs'

const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const fingerprint=value=>hash(JSON.stringify(value))
const apps=['starter','preferences','shop','site']
const docs=join(root,'examples/docs')

function release(path){
  const {framework,generator,runtimes,version}=json(path)
  assert.equal(framework.name,'vessel-react')
  assert.equal(generator.name,'create-vessel-app')
  for(const item of [framework,generator]){
    assert.match(version,/^\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/)
    assert.equal(item.version,version)
    assert.equal(item.filename,item.name+'-'+version+'.tgz')
  }
  const packages=[framework,generator].map(item=>{
    const bytes=checked(dirname(path),item)
    assert.equal(bytes.length,item.size)
    return bytes
  })
  const metadata=execFileSync('tar',['-xOzf','-','package/package.json'],{input:packages[0]})
  const extract=(index,dir)=>{
    mkdirSync(dir,{recursive:true})
    execFileSync('tar',['-xzf','-','--strip-components','1','-C',dir],{input:packages[index]})
    const pkg=json(join(dir,'package.json'))
    assert.equal(pkg.name,[framework,generator][index].name)
    assert.equal(pkg.version,version)
  }
  return {ref:{version,manifest:digest(path),sdk:framework.integrity,installer:generator.integrity},
    runtimes,metadata,extract}
}

function fixture(pack,name,base,app){
  if(name==='starter'){
    const bin=join(base,'cli')
    pack.extract(1,bin)
    const env={PATH:process.env.PATH,HOME:base,CI:'true',npm_config_offline:'true'}
    command(base,['app','--no-install','--offline'],env,join(bin,'bin/create-vessel-app.mjs'))
    const pin=json(join(app,'package-lock.json')).packages['node_modules/vessel-react']
    assert.equal(pin.version,pack.ref.version)
    assert.equal(pin.integrity,pack.ref.sdk)
    assert.equal(pin.resolved,'https://registry.npmjs.org/vessel-react/-/vessel-react-'+pack.ref.version+'.tgz')
    return
  }
  if(name==='shop')createShop(app,{sdk:'vessel-react'})
  else if(name==='site'){
    for(const file of ['app','lib','public','tsconfig.json'])
      cpSync(join(docs,file),join(app,file),{recursive:true})
  }else{
    assert.equal(name,'preferences')
    const heading='### app/preferences/page.tsx\n\n\x60\x60\x60tsx\n'
    const parts=text(join(docs,'public/data.md')).split(heading)
    assert.equal(parts.length,2,'Review the preferences example in the data guide')
    const end=parts[1].indexOf('\n\x60\x60\x60')
    assert.ok(end>0)
    const page=parts[1].slice(0,end)
    assert.ok(page.includes('function action(')&&page.includes('function load(')&&page.includes('method="post"'))
    mkdirSync(join(app,'app/preferences'),{recursive:true})
    writeFileSync(join(app,'app/preferences/page.tsx'),page+'\n')
    cpSync(join(root,'examples/shop/tsconfig.json'),join(app,'tsconfig.json'))
  }
  writeFileSync(join(app,'package.json'),JSON.stringify({name:'app',private:true,type:'module'}))
}

function inspect(dir,manifest,linked,embeddedRoutes){
  if(linked.status==='rejected')throw linked.reason
  const {source,notices}=linked.value
  const {id,assets,routes}=manifest
  const {lines,assetId}=embeddedRoutes(manifest)
  assert.ok(!manifest.prerendered?.length&&lines.length&&routes.length&&source.length)
  const files=new Map()
  const browser=[]
  const content=assets.map(asset=>{
    const {kind,path,type,cache,file,bytes,compressed,gzip}=asset
    const raw=readFileSync(join(dir,file))
    assert.equal(raw.length,bytes)
    const sha=hash(raw)
    let encoded
    if(compressed){
      const compressedFile=readFileSync(join(dir,compressed))
      assert.equal(compressedFile.length,gzip)
      encoded=hash(compressedFile)
    }
    if(kind==='asset'){
      assert.ok(!files.has(path))
      browser.push([path,sha])
      files.set(path,compressed?gzip:bytes)
    }
    return [assetId(kind,path),kind,path,type,cache,sha,encoded]
  })
  const pages=routes.filter(r=>r.kind==='page').map(route=>{
    const initial=route.js.reduce((sum,path)=>{
      assert.ok(files.has(path),'Missing initial asset '+path)
      return sum+files.get(path)
    },0)
    assert.equal(initial===0,route.delivery.mode==='html')
    return {pattern:route.pattern,mode:route.delivery.mode,initial}
  })
  assert.ok(pages.length)
  return {id,pages,routes:routes.length,routeTable:fingerprint(lines),server:hash(source),
    bytes:Buffer.byteLength(source),notices:fingerprint(notices),assets:assets.length,
    inventory:fingerprint(content),browser:fingerprint(browser.sort())}
}

async function build(pack,name,control){
  const base=mkdtempSync(join(root,'.work/compare-outputs-'))
  try{
    const app=join(base,'app')
    fixture(pack,name,base,app)
    const sdk=join(app,'node_modules/vessel-react')
    pack.extract(0,sdk)
    assert.deepEqual(json(join(sdk,'bin/runtimes.json')),pack.runtimes)
    if(control){
      // The site intentionally prints the installed SDK version. In two
      // extra scratch builds vary just that field, never normalize a result.
      assert.equal(name,'site')
      const path=join(sdk,'package.json')
      assert.deepEqual({...json(path),version:control.ref.version},JSON.parse(control.metadata))
      writeFileSync(path,control.metadata)
    }
    const load=file=>import(pathToFileURL(join(sdk,'src',file+'.mjs')).href)
    const {buildApp}=await load('build')
    const {bundle}=await load('standalone/bundle')
    const {embeddedRoutes}=await load('standalone/manifest')
    let result
    await buildApp(app,(dir,manifest,linked)=>{
      result=inspect(dir,manifest,linked,embeddedRoutes)
    },manifest=>bundle(app,manifest),{prerender:false})
    assert.ok(result)
    if(name==='preferences')assert.deepEqual(result.pages,[{pattern:'/preferences',mode:'html',initial:0}])
    return result
  }finally{rmSync(base,{recursive:true,force:true})}
}

assert.equal(process.argv.length,5,'Usage: node tests/production/linked-outputs.mjs BEFORE.json AFTER.json NEW.json')
const [before,after,out]=process.argv.slice(2).map(p=>resolve(p))
assert.ok(!existsSync(out),'Choose a new output file')
const a=release(before), b=release(after)
assert.deepEqual(b.runtimes,a.runtimes,'Compare tooling-only changes with the same pinned hosts')
process.env.NODE_ENV='production'
mkdirSync(join(root,'.work'),{recursive:true})
const matches={}
let site
for(const name of apps){
  const x=await build(a,name), y=await build(b,name)
  if(name==='site'&&a.ref.version!==b.ref.version){
    const metadata=text(join(docs,'app/metadata.tsx'))
    assert.ok(metadata.includes('from "vessel-react/package.json"')&&metadata.includes('sdk.version'))
    assert.notEqual(y.id,x.id,'The site should expose its SDK version')
    assert.deepEqual(await build(a,name,b),y,'Changing just the version should reproduce the new site')
    assert.deepEqual(await build(b,name,a),x,'Reverting just the version should reproduce the previous site')
    site={before:x,after:y,changesFromVersionOnly:true}
    console.log(name,x.id,'to',y.id,'both version controls matched')
    continue
  }
  assert.deepEqual(y,x,'The standalone compiler output changed for '+name)
  matches[name]=x
  console.log(name,x.id,x.routes,'routes',x.assets,'assets',x.bytes,'server bytes')
}
writeFileSync(out,JSON.stringify({qualifies:false,node:process.version,platform:process.platform+'-'+process.arch,
  prerender:false,before:a.ref,after:b.ref,matches,site},null,2)+'\n',{flag:'wx'})
console.log('Verified linked programs, notices, routes and assets. No native executable was run.')
