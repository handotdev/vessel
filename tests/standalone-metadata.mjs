// Exercise the packed entry points. A browser may repair malformed head
// placement, so inspect the raw bytes as well as the hydrated document.
import assert from 'node:assert/strict'
import {copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {launch} from '../standalone/tests/service.mjs'
import {testBrowser} from './release-browser.mjs'
import {testSDK} from './test-sdk.mjs'
import {command,digest,json,root,serve,watchErrors} from './support.mjs'

const {values}=parseArgs({options:{stage:{type:'string'},browser:{type:'boolean'},output:{type:'string'}}})
const stage=values.stage?resolve(values.stage):join(root,'.work/npm-release')
const {framework}=json(join(stage,'manifest.json'))
const home=mkdtempSync(join(root,'.work/metadata-'))
const app=join(home,'album'),isolated=join(home,'runtime'),exe=join(isolated,'album')
const env={HOME:home,PATH:process.env.PATH,VESSEL_RUNTIME_CACHE:join(home,'cache'),npm_config_offline:'true'}
const report={version:framework.version,sdk:framework.integrity,rows:[]}
let browser

function put(folder,name,source){
  mkdirSync(join(app,folder),{recursive:true})
  writeFileSync(join(app,folder,name),source)
}

function page(){
  put('app','page.tsx',`
    import { useId, useState } from 'react'
    import type { LoadContext, PageProps } from 'vessel-react'
    export const prerender = true
    export function load({request}: LoadContext) {
      return { title: request.headers.get('cookie')?.includes('listener=one') ? 'Private shelf' : 'Café records' }
    }
    export default function Album({data}: PageProps<typeof load>) {
      const [likes, setLikes] = useState(0)
      const id = useId()
      return <>
        <title>{data.title}</title>
        <meta name="description" content={data.title}/>
        <script async src="/resource.js"/>
        <style href="shelf" precedence="low">{'p::before{content:"<div>"}'}</style>
        <script async src="/in-place.js" onLoad={() => {}}/>
        <main><h1>{data.title}</h1>
          <label htmlFor={id}>Rating</label><input id={id}/>
          <button onClick={() => setLikes(n => n + 1)}>{likes}</button>
        </main>
      </>
    }
  `)
  for(const name of ['resource','in-place'])
    put('public',name+'.js',`window['${name}Runs']=(window['${name}Runs']||0)+1`)
}

async function inspect(server,engine,live,signed){
  const title=signed?'Private shelf':'Café records'
  const cache=signed||live?'fresh':'prerender'
  const response=await fetch(server.url,{headers:signed?{cookie:'listener=one'}:{}})
  assert.equal(response.status,200)
  assert.equal(response.headers.get('x-bless-engine'),engine)
  assert.equal(response.headers.get('x-bless-cache'),cache)
  const html=await response.text()
  const [head,body,...extra]=html.split('</head>')
  assert.equal(extra.length,0)
  for(const tag of ['<title>'+title+'</title>','<meta name="description" content="'+title+'"',
    'src="/resource.js"','p::before{content:"<div>"}'])
    assert.ok(head.includes(tag),engine+' '+cache+' missing '+tag+' from the head')
  assert.ok(body.startsWith('<body><div id="bless"><script async="" src="/in-place.js"></script>'))
  assert.ok(!head.includes('src="/in-place.js"'))
  assert.ok(!body.includes('<title>'))
  assert.equal(html.match(/<div id="bless">/g).length,1)
  assert.ok(!html.includes(signed?'Café records':'Private shelf'))
  const id=body.match(/<input id="([^"]+)"/)?.[1]
  assert.ok(id)
  if(browser)for(const enabled of [false,true]){
    const visit=await browser.newPage({javaScriptEnabled:enabled})
    const errors=watchErrors(visit)
    try{
      if(signed)await visit.context().addCookies([{name:'listener',value:'one',url:server.url}])
      const document=await visit.goto(server.url)
      assert.equal(document.headers()['x-bless-engine'],engine)
      assert.equal(document.headers()['x-bless-cache'],cache)
      if(enabled)await visit.locator('html[data-bless-ready=true]').waitFor()
      assert.equal(await visit.title(),title)
      assert.equal(await visit.locator('head title').count(),1)
      assert.equal(await visit.locator('head meta[name=description]').getAttribute('content'),title)
      assert.equal(await visit.locator('body > #bless').count(),1)
      assert.equal(await visit.getByLabel('Rating').getAttribute('id'),id)
      assert.equal(await visit.getByRole('heading').textContent(),title)
      if(enabled){
        const button=visit.getByRole('button')
        await button.click()
        await visit.getByRole('button',{name:'1',exact:true}).waitFor()
        assert.deepEqual(await visit.evaluate(()=>[window.resourceRuns,window['in-placeRuns']]),[1,1])
      }
      assert.deepEqual(errors,[])
    }finally{await visit.close()}
  }
  report.rows.push({engine,cache,live,signed,bytes:Buffer.byteLength(html),visits:browser?2:0})
}

try{
  const bin=testSDK(app,{stage})
  page()
  copyFileSync(join(root,'tests/fixture/tsconfig.json'),join(app,'tsconfig.json'))
  mkdirSync(isolated)
  if(values.browser){
    browser=await testBrowser()
    report.browser=browser.version()
  }
  for(const [engine,live] of [['standalone',false],['standalone',true],['blood',false],['node',false]]){
    const standalone=engine==='standalone'
    if(standalone){
      command(app,['build','--standalone','--offline',...(live?['--no-prerender']:[])],env,bin)
      copyFileSync(join(app,'dist/album'),exe)
      const info=JSON.parse(command(app,['verify',exe,'--json'],env,bin))
      assert.equal(info.sha256,digest(exe))
      assert.equal(info.prerendered,Number(!live))
      assert.equal(info.prerenderDisabled,live)
      assert.deepEqual(readdirSync(isolated),['album'])
      report[live?'live':'snapshot']=info
    }else if(engine==='blood')command(app,['build'],env,bin)
    const server=standalone?await launch(exe,{cwd:isolated}):await serve(app,{engine,bin,env})
    try{
      for(const signed of [false,true,false])await inspect(server,engine,live,signed)
    }finally{await server.stop()}
  }
  assert.equal(report.rows.length,12)
  assert.notEqual(report.live.sha256,report.snapshot.sha256)
  if(values.output)writeFileSync(values.output,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  console.log('Verified metadata in 12 responses and',report.rows.reduce((n,row)=>n+row.visits,0),'browser visits',report.version)
}finally{
  await browser?.close()
  rmSync(home,{recursive:true,force:true})
}
