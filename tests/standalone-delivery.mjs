// Build the exact same source with and without prerendering. Keep the server
// isolated while changing its environment to distinguish live and built HTML.
import assert from 'node:assert/strict'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {command,digest,explain,json,root} from './support.mjs'
import {testSDK} from './test-sdk.mjs'
import {launch} from '../standalone/tests/service.mjs'

const {values:{stage}}=parseArgs({options:{stage:{type:'string'}}})
const tmp=mkdtempSync(join(root,'.work/live-app-'))
const app=join(tmp,'notes'),cwd=join(tmp,'clean'),exe=join(cwd,'copy')
const env={HOME:tmp,PATH:process.env.PATH,VESSEL_RUNTIME_CACHE:join(tmp,'cache'),npm_config_offline:'true'}
const opts=['build','--standalone','--offline']
const dir=join(app,'.vessel/build')
const flags='--no-prerender'
let observed=0

// A trace header is allowed on a public snapshot. It must stay visible
// when credentials, other metadata or the build policy select live code.
async function tracedReads(server,live,build){
  const traceparent='synthetic-trace',cloud='synthetic-cloud'
  const traced={traceparent,'x-cloud-trace-context':cloud}
  const reads=[
    [{traceparent},true],
    [{'x-cloud-trace-context':cloud},true],
    [traced,true],
    [{...traced,cookie:'id=1'},false],
    [{...traced,authorization:'Bearer synthetic'},false],
    [{...traced,baggage:'group=A'},false],
    [{...traced,tracestate:'example=a'},false],
    [{...traced,'x-tenant':'A'},false],
    [{...traced,'x-serverless-authorization':'synthetic'},false],
    [{...traced,'x-forwarded-client-cert':'synthetic'},false],
    [{...traced,traceparent:'after-private'},true]
  ]
  for(const [extra,publicRead] of reads)for(const format of ['html','json','head']){
    const cached=publicRead&&!live
    const headers=format==='html'?{...extra,accept:'text/html'}:{...extra,
      accept:'application/vnd.vessel+json','x-vessel-build':build,'sec-fetch-dest':'empty'}
    const response=await server.get('/records/A',{method:format==='head'?'HEAD':'GET',headers})
    assert.equal(response.status,200)
    assert.equal(response.headers.get('x-bless-engine'),'standalone')
    assert.equal(response.headers.get('x-bless-cache'),cached?'prerender':'fresh',
      format+' with '+Object.keys(extra).join(', ')+' (live only '+live+')')
    assert.match(response.headers.get('cache-control'),/no-store/)
    assert.equal(response.headers.get('set-cookie'),null)
    const viewer=extra.cookie?'alice':'guest'
    const title=cached?'built A guest':['live A',viewer,extra.traceparent,extra['x-cloud-trace-context']].filter(Boolean).join(' ')
    if(format==='head')assert.equal(await response.text(),'')
    else if(format==='json'){
      const data=await response.json()
      assert.equal(data.build,build)
      assert.deepEqual(data.data,{title})
    }else{
      const body=await response.text()
      assert.ok(body.includes('<h1>'+title+'</h1>'))
      if(cached)assert.doesNotMatch(body,/alice|synthetic-|after-private/)
    }
    observed++
  }
}

try{
  const bin=testSDK(app,stage?{stage:resolve(stage)}:{})
  const run=(args,stage='built')=>command(app,args,{...env,SITE_PHASE:stage},bin)
  const src=join(app,'app/records/[...pieces]/page.tsx')
  mkdirSync(join(src,'..'),{recursive:true})
  mkdirSync(cwd)
  copyFileSync(join(root,'tests/fixture/tsconfig.json'),join(app,'tsconfig.json'))
  writeFileSync(src,`
    import type {LoadContext,PageProps} from 'vessel-react'
    export const prerender = true
    export function generateStaticParams(){
      if(process.env.SITE_PHASE==='absent')throw new Error('no catalogue during build')
      return [{pieces:['A']}]
    }
    export function load({request,params}:LoadContext<never,'pieces'>){
      if(process.env.SITE_PHASE==='absent')throw new Error('no data during build')
      const user=request.headers.get('cookie')==='id=1'?'alice':'guest'
      return {title:[process.env.SITE_PHASE,params.pieces.join('-'),user,
        request.headers.get('traceparent'),request.headers.get('x-cloud-trace-context')].filter(Boolean).join(' ')}
    }
    export default function Page({data}:PageProps<typeof load>){return <h1>{data.title}</h1>}
  `)
  const original=digest(src)
  assert.match(run(['build','--help']),/--no-prerender/)
  for(const args of [['build'],['dev'],['export'],['start'],['runtime'],['verify'],['explain','/records/A']]){
    assert.throws(()=>run([...args,flags]),e=>e.status===1&&/standalone|vessel runtime|vessel verify/.test(e.stderr))
  }
  const receipts=[]
  for(const live of [false,true,false]){
    const printed=run(live?[...opts,flags]:opts,live?'absent':'built')
    if(live)assert.match(printed,/Prerendering disabled/)
    const r=json(join(dir,'standalone.json'))
    const manifest=json(join(dir,'manifest.json'))
    const path=join(app,r.output)
    const expected=live?0:1
    assert.equal(digest(path),r.sha256)
    assert.equal(digest(src),original)
    assert.equal(r.prerender.pages,expected)
    assert.equal(!!r.prerender.disabled,live)
    assert.equal(existsSync(join(dir,'prerender.bin')),!live)
    assert.equal(manifest.prerendered?.length??0,expected)
    const fact=explain(app,'/records/A',env,bin).build
    assert.equal(fact.standalone.state,'packaged')
    assert.equal(!!fact.prerender?.eligible,!live)
    assert.deepEqual(fact.executable.prerender,r.prerender)
    if(live)assert.match(run(['explain','/records/A']),/Prerendering disabled/)
    const assets=manifest.assets.filter(a=>a.kind==='asset').map(a=>[a.path,digest(join(dir,a.file))])
    if(receipts.length)assert.deepEqual(assets,receipts[0].assets)
    const check=JSON.parse(run(['verify','--json']))
    assert.equal(check.prerendered,expected)
    assert.equal(check.prerenderDisabled,live)
    assert.equal(check.sha256,r.sha256)
    if(receipts.length)assert.throws(()=>run(['verify',exe]),e=>e.status===1)
    copyFileSync(path,exe)
    assert.deepEqual(readdirSync(cwd),['copy'])
    assert.deepEqual(JSON.parse(run(['verify',exe,'--json'])),check)
    const server=await launch(exe,{cwd,env:{SITE_PHASE:'live'}})
    try{
      for(const key of ['A','B'])for(const cookie of ['', 'id=1',''])for(const html of [true,false]){
        const cached=!live&&key==='A'&&!cookie
        const title=(cached?'built':'live')+' '+key+' '+(cookie?'alice':'guest')
        const accept=html?'text/html':'application/vnd.vessel+json'
        const res=await server.get('/records/'+key,{headers:{accept,...(cookie?{cookie}:{})}})
        assert.equal(res.status,200)
        assert.equal(res.headers.get('x-bless-engine'),'standalone')
        assert.equal(res.headers.get('x-bless-cache')==='prerender',cached)
        assert.match(res.headers.get('cache-control'),/no-store/)
        assert.equal(res.headers.get('set-cookie'),null)
        if(html){
          const body=await res.text()
          assert.ok(body.includes('<h1>'+title+'</h1>'))
          if(!cookie)assert.ok(!body.includes('alice'))
        }else{
          const snapshot=await res.json()
          assert.equal(snapshot.build,r.build)
          assert.deepEqual(snapshot.data,{title})
        }
      }
      await tracedReads(server,live,r.build)
    }finally{await server.stop()}
    receipts.push({...check,assets})
    if(live){
      assert.throws(()=>run(opts,'absent'),e=>e.status===1&&/no catalogue during build/.test(e.stderr))
      assert.deepEqual(JSON.parse(run(['verify','--json'])),check)
      assert.equal(digest(path),r.sha256)
    }
  }
  assert.deepEqual(receipts[0],receipts[2])
  assert.notEqual(receipts[0].build,receipts[1].build)
  assert.notEqual(receipts[0].sha256,receipts[1].sha256)
  assert.equal(observed,99)
  console.log('Same source and browser assets, 36 isolated responses, 99 traced reads, failed build preserved, snapshots restored.')
}finally{rmSync(tmp,{recursive:true,force:true})}
