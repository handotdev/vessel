// A single packed app, response contract and browser walk on all three engines.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { command, digest, explain, json, root, serve, text, watchErrors } from './support.mjs'
import { addDatabaseCheck, checkDatabase } from './packed-privacy.mjs'
import { checkRanges, checkReplacement, downloadFiles } from './public-downloads.mjs'
import { testSDK } from './test-sdk.mjs'
import { testBrowser } from './release-browser.mjs'
import { launch } from '../standalone/tests/service.mjs'

const {values:{browser:withBrowser,linux,output}}=parseArgs({options:{
  browser:{type:'boolean'},linux:{type:'boolean'},output:{type:'string'}
}})
if(output)assert.ok(!linux&&withBrowser&&!existsSync(output),'Record the local --browser run to a new file')
const home=mkdtempSync(join(root,'.work/route-parity-'))
const app=join(home,'parity'), cwd=join(home,'isolated'), exe=join(cwd,'parity')
const env={PATH:process.env.PATH,HOME:home,VESSEL_RUNTIME_CACHE:join(home,'cache'),npm_config_offline:'true',SITE_PHASE:'built'}
const accepts=['application/vnd.vessel+json','application/vnd.bless+json']
const nav={accept:accepts[0]}
let browser

function put(path,text){
  const file=join(app,path)
  mkdirSync(dirname(file),{recursive:true})
  writeFileSync(file,text)
}
function writeFixture(policy){
  const end=policy==='always'?'/':''
  put('app/layout.tsx','export default ({children}:{children:React.ReactNode})=><main>{children}</main>')
  put('app/404.tsx','export default ({data}:import("vessel-react").ErrorPageProps)=><h1>{"Missing "+data.status}</h1>')
  put('app/error.tsx','export default ({data}:import("vessel-react").ErrorPageProps)=><h1>{"Failure "+data.status}</h1>')
  put('app/docs/new/page.tsx',`import { Link } from 'vessel-react'
    export default ()=><><h1>Literal</h1>
    <Link href="/old/a/b">Docs</Link><Link href="/absent${end}">Missing</Link>
    <Link href="/docs/error/a${end}">Failure</Link>
    <Link href="/docs/partner/303${end}">Partner</Link></>`)
  put('app/docs/[id]/page.tsx','export default ()=><h1>Single</h1>')
  put('app/read/[...pieces]/page.tsx',`
    import type {LoadContext,PageProps} from 'vessel-react'
    export const prerender=true
    export function generateStaticParams(){return [{pieces:['one']},{pieces:['café','two']}]}
    export function load({request,params}:LoadContext<never,'pieces'>){
      const user=request.headers.get('cookie')||'visitor'
      return {name:process.env.SITE_PHASE+' '+params.pieces.join(' / ')+' '+user,body:'z'.repeat(185789)}
    }
    export default function Read({data}:PageProps<typeof load>){return <><h1>{data.name}</h1><p>{data.body}</p></>}
  `)
  put('app/[a]/[b]/[c]/route.ts','export function GET(){return new Response("less specific")}')
  put('app/api/[...parts]/route.ts',`export function GET(req:Request,{params}:{params:{parts:string[]}}){return Response.json(params.parts)}`)
  put('app/docs/[...parts]/page.tsx',`
    import type {LoadContext,ActionContext,PageProps} from 'vessel-react'
    export function load({params}:LoadContext<never,'parts'>){
      if(params.parts[0]==='gone')throw new Response('hidden details',{status:404,headers:{'x-case':'gone'}})
      if(params.parts[0]==='error')throw Error('hidden details')
      if(params.parts[0]==='local')throw new Response(null,{status:303,headers:{location:'/docs/new'}})
      if(params.parts[0]==='partner'){
        const headers=new Headers({location:'https://partner.invalid/thanks?cart=5#done',
          'clear-site-data':'"cache"','x-internal-note':'for redirects only','cache-control':'public, max-age=1200'})
        headers.append('set-cookie','cart=; Path=/; Max-Age=0')
        headers.append('set-cookie','view=compact; Path=/')
        throw new Response(null,{status:Number(params.parts[1]),headers})
      }
      return params.parts
    }
    export function action({params,formData}:ActionContext<never,'parts'>){
      if(formData.has('missing'))throw new Response('hidden details',{status:404,headers:{'x-case':'no record'}})
      if(formData.has('fail'))throw Error('hidden details')
      if(formData.get('check')!==params.parts.join('/'))return {error:'Wrong path'}
    }
    export default function Docs({data,actionData}:PageProps<typeof load,typeof action>){
      if(data[0]==='render')throw Error('hidden details')
      return <><h1>{data.join(' / ')}</h1><p>{actionData?.error}</p>
        <form method="post"><button name="fail" value="1">Fail save</button></form></>
    }
  `)
  put('vessel.config.json',JSON.stringify({trailingSlash:policy,redirects:[
    ...Array.from({length:24},(_,i)=>({source:'/archive/'+i+'/:key',destination:'/docs/:key'+end})),
    {source:'/old/[...parts]',destination:'/docs/[...parts]'+end+'?from=old#intro',permanent:true},
    {source:'/offsite',destination:'https://example.invalid/guide'},
    {source:'/logo.txt',destination:'/docs/new'+end},
    {source:'/docs/alias',destination:'/docs/new'+end},
    {source:'/loop1',destination:'/loop2'},{source:'/loop2',destination:'/loop1'}
  ]}))
  put('public/logo.txt','old logo')
  put('public/readme.txt','original text')
  put('public/zero.bin','')
  put('public/sample.bin',policy[0].repeat(8192))
  if(policy==='ignore')for(const [name,bytes] of downloadFiles())put('public/'+name,bytes)
  put('public/icon','no extension')
  put('public/bulk.txt','vessel-public-'.repeat(16384))
}

async function exercise(server,engine,policy,build){
  const end=policy==='always'?'/':''
  const docs='/docs/a/b'+end
  const replies=[],visits=[]
  async function read(path,status,{method='GET',headers={},body,location}={}){
    const description=[engine,policy,method,path,headers.accept].join(' ')
    const response=await server.get(path,{method,headers,body,redirect:'manual'})
    const result=await response.text()
    replies.push([method,path,headers.accept??'',headers['accept-encoding']??'',response.status,
      response.headers.get('location')])
    assert.equal(response.status,status,description)
    assert.equal(response.headers.get('x-bless-engine'),engine,description)
    assert.equal(response.headers.get('location'),location??null,description)
    if(method==='HEAD')assert.equal(result,'',description)
    assert.doesNotMatch(result,/hidden details|file:\/\/|\.tsx|at (?:load|render)\b/)
    if(accepts.includes(headers.accept) && method==='GET'){
      // Same-origin loader redirects stay HTTP 303 responses with an
      // empty body. Only navigation data and offsite moves return JSON.
      if(location!==undefined){
        assert.equal(status,303,description)
        assert.equal(result,'',description)
        assert.equal(response.headers.get('content-type'),null,description)
      }else assert.match(response.headers.get('content-type'),/application\/json/,description)
      assert.match(response.headers.get('cache-control'),/no-store/,description)
    }
    return {result,headers:response.headers}
  }
  async function redirect(path,status,location){
    for(const method of ['GET','POST','HEAD'])
      await read(path,status,{method,location,body:method==='POST'?'check=wrong':undefined})
    for(const accept of accepts){
      const {result,headers}=await read(path,200,{headers:{accept}})
      assert.deepEqual(JSON.parse(result),{redirect:location})
      assert.equal(headers.get('x-bless-redirect'),'1')
      assert.match(headers.get('vary'),/accept/i)
    }
  }
  assert.match((await read('/docs/new'+end,200)).result,/<h1>Literal<\/h1>/)
  assert.match((await read('/docs/id'+end,200)).result,/<h1>Single<\/h1>/)
  assert.equal((await read('/other/a/b'+end,200)).result,'less specific')
  assert.deepEqual(JSON.parse((await read('/api/a/b/c'+end,200)).result),['a','b','c'])
  const encoded='/docs/caf%C3%A9/%252F'+end
  assert.match((await read(encoded,200)).result,/<h1>café \/ %2F<\/h1>/)
  for(const accept of accepts)
    assert.deepEqual(JSON.parse((await read(encoded,200,{headers:{accept}})).result).data,['café','%2F'])
  await read('/docs/a/%2F'+end,400)
  await read(docs,200,{method:'HEAD'})
  await read('/docs/id'+end,405,{method:'POST'})
  await read('/unknown'+end,404,{method:'POST'})
  const path='/read/caf%C3%A9/two'+end
  for(const encoding of ['identity','gzip']){
    for(const accept of ['text/html',...accepts]){
      const headers={accept,'accept-encoding':encoding,'x-vessel-build':build}
      const item=await read(path,200,{headers})
      assert.equal(item.headers.get('x-bless-cache'),'prerender',engine+' '+policy+' '+accept)
      assert.equal(item.headers.get('content-encoding'),encoding==='gzip'?'gzip':null)
      assert.match(item.headers.get('cache-control'),/private, no-store/)
      assert.match(item.headers.get('vary'),/Accept/i)
      if(accept==='text/html'){
        assert.match(item.result,/<h1>built café \/ two visitor<\/h1>/)
        assert.ok(item.result.includes('z'.repeat(185789)))
      }else{
        const snapshot=JSON.parse(item.result)
        assert.equal(snapshot.build,build)
        assert.deepEqual(snapshot.data,{name:'built café / two visitor',body:'z'.repeat(185789)})
      }
      const head=await read(path,200,{headers,method:'HEAD'})
      assert.equal(head.headers.get('x-bless-cache'),'prerender')
      assert.equal(head.headers.get('content-length'),item.headers.get('content-length'))
    }
  }
  for(const extra of [{cookie:'person=private'},{authorization:'trial'},{'x-user':''},
    {'x-forwarded-user':'private'},{range:'bytes=0-4'},{'cache-control':'no-cache'},{pragma:'no-cache'}]){
    const item=await read(path,200,{headers:{...nav,...extra}})
    assert.equal(item.headers.get('x-bless-cache'),'fresh',engine+' '+JSON.stringify(extra))
    assert.equal(JSON.parse(item.result).data.name,'live café / two '+(extra.cookie||'visitor'))
  }
  for(const fresh of [path+'?preview',path.replace('caf','%63af'),'/read/other'+end]){
    const item=await read(fresh,200,{headers:nav})
    assert.equal(item.headers.get('x-bless-cache'),'fresh')
    assert.match(JSON.parse(item.result).data.name,/^live /)
  }
  for(const extra of [{'x-vessel-build':'expired'},{'sec-fetch-dest':'empty'}])
    assert.deepEqual(JSON.parse((await read(path,200,{headers:{...nav,...extra}})).result),{reload:true})
  await read('/read/one'+end,405,{method:'POST'})
  await read('/prerender.bin',404)
  const after=await read('/read/one'+end,200,{headers:nav})
  assert.equal(after.headers.get('x-bless-cache'),'prerender')
  assert.equal(JSON.parse(after.result).data.name,'built one visitor')
  for(const [path,status] of [['/',404],['/docs'+end,404],['/loop1'+end,404],['/docs/gone/a'+end,404],['/docs/error/a'+end,500]]){
    const heading=status===404?'Missing 404':'Failure 500'
    const html=await read(path,status)
    assert.ok(html.result.includes('<main><h1>'+heading+'</h1></main>'),path)
    if(path.includes('/gone/'))assert.equal(html.headers.get('x-case'),'gone')
    await read(path,status,{method:'HEAD'})
    for(const accept of accepts){
      const snapshot=JSON.parse((await read(path,status,{headers:{accept,'x-vessel-build':build}})).result)
      assert.equal(snapshot.build,build)
      assert.equal(snapshot.data.status,status)
      assert.ok(snapshot.route.modules.length)
    }
    // A matched page rejects a stale build before calling load. A router
    // miss already knows its 404 status when requesting a full document.
    const stale=/^\/docs\/(gone|error)\//.test(path) ? 200 : 404
    assert.deepEqual(JSON.parse((await read(path,stale,{headers:{...nav,'x-vessel-build':'old'}})).result),{reload:true})
  }
  assert.match((await read('/docs/render/a'+end,500)).result,/<h1>Failure 500<\/h1>/)
  await redirect('/old/a/b?q=one+two&q=3',308,docs+'?from=old&q=one+two&q=3#intro')
  await redirect('/archive/23/caf%C3%A9',307,'/docs/caf%C3%A9'+end)
  await redirect('/docs/alias',307,'/docs/new'+end)
  await redirect('/offsite?q=1',307,'https://example.invalid/guide?q=1')
  if(policy!=='ignore'){
    await redirect('/docs/new'+(end?'':'/')+'?input=1',308,'/docs/new'+end+'?input=1')
    await redirect('/docs/a/b'+(end?'':'/'),308,docs)
  } else await read('/docs/new/',200)
  const post={method:'POST',headers:{origin:server.url,'content-type':'application/x-www-form-urlencoded'}}
  await read(docs,303,{...post,body:'check=a%2Fb',location:docs})
  assert.match((await read(docs,422,{...post,body:'check=a'})).result,/<p>Wrong path<\/p>/)
  for(const [status,value] of [[200,'a%2Fb'],[422,'bad']]){
    const snapshot=JSON.parse((await read(docs,status,{...post,headers:{...post.headers,...nav},body:'check='+value})).result)
    assert.deepEqual(snapshot.data,['a','b'])
    assert.equal(snapshot.actionData?.error,status===422?'Wrong path':undefined)
  }
  // Preserve the failed submission across an upgrade. A document reload
  // would turn the failed POST into a successful GET and hide the problem.
  for(const [body,status,heading] of [['missing=1',404,'Missing 404'],['fail=1',500,'Failure 500']]){
    const page=await read(docs,status,{...post,body})
    assert.ok(page.result.includes('<main><h1>'+heading+'</h1></main>'),engine+' custom POST '+status)
    assert.match(page.headers.get('cache-control'),/no-store/)
    if(status===404)assert.equal(page.headers.get('x-case'),'no record')
    for(const accept of accepts){
      const run=async id=>{
        const headers={...post.headers,accept,'x-vessel-build':id}
        const reply=await read(docs,status,{method:'POST',headers,body})
        assert.match(reply.headers.get('cache-control'),/no-store/)
        return JSON.parse(reply.result)
      }
      const current=await run(build)
      assert.equal(current.build,build)
      assert.equal(current.submitted,true)
      assert.equal(current.data.status,status)
      assert.ok(current.route.modules.length)
      const stale=await run('old')
      assert.equal(stale.error.status,status)
      assert.equal(stale.reload,undefined)
      assert.equal(stale.route,undefined)
    }
  }
  const missing=await read('/missing'+end,404,{...post,body:'missing=1'})
  assert.doesNotMatch(missing.result,/Missing 404/)

  // Only the browser may follow an offsite navigation. Keep cookie updates
  // and Clear-Site-Data, dropping the redirect's other application headers.
  for(const status of [301,302,303,307,308]){
    const path='/docs/partner/'+status+end, location='https://partner.invalid/thanks?cart=5#done'
    await read(path,status,{location})
    for(const accept of accepts){
      const {result,headers}=await read(path,200,{headers:{accept,'x-vessel-build':build}})
      assert.deepEqual(JSON.parse(result),{redirect:location})
      assert.equal(headers.get('x-bless-redirect'),'1')
      assert.equal(headers.get('x-internal-note'),null)
      assert.equal(headers.get('clear-site-data'),'"cache"')
      assert.deepEqual(headers.getSetCookie(),['cart=; Path=/; Max-Age=0','view=compact; Path=/'])
      assert.match(headers.get('vary'),/accept/i)
    }
  }
  for(const accept of accepts){
    const {headers}=await read('/docs/local/one'+end,303,{headers:{accept},location:'/docs/new'})
    assert.equal(headers.get('x-bless-redirect'),null)
  }
  await redirect('/logo.txt',307,'/docs/new'+end)
  await redirect('/logo.txt?known=1',307,'/docs/new'+end+'?known=1')
  assert.equal((await read('/logo.txt?ignored=%250a',200)).result,'old logo')
  await read('/logo.txt?ignored=%250a',200,{method:'HEAD'})
  await read('/logo.txt?ignored=%250a',405,{method:'POST'})
  // The user-visible asset contract must survive a runtime change.
  const full=await read('/readme.txt',200)
  assert.equal(full.result,'original text')
  assert.equal(full.headers.get('accept-ranges'),'bytes',engine+' public downloads')
  const tag=full.headers.get('etag')
  assert.match(tag,/^"[A-Za-z0-9_-]{43}"$/)
  const slice=await read('/readme.txt',206,{headers:{range:'bytes=0-7','if-range':tag}})
  assert.equal(slice.result,'original')
  assert.equal(slice.headers.get('content-range'),'bytes 0-7/13')
  assert.equal((await read('/readme.txt',206,{headers:{range:'bytes=-4'}})).result,'text')
  for(const value of ['"different"','W/'+tag]){
    const fallback=await read('/readme.txt',200,{headers:{range:'bytes=1-2','if-range':value}})
    assert.equal(fallback.result,full.result)
    assert.equal(fallback.headers.get('content-range'),null)
  }
  const invalid=await read('/readme.txt',416,{headers:{range:'bytes=13-'}})
  assert.equal(invalid.headers.get('content-range'),'bytes */13')
  assert.equal(invalid.result,'')
  const blocked=await read('/readme.txt',412,{headers:{'if-match':'W/'+tag,'if-none-match':'*'}})
  assert.equal(blocked.result,'')
  for(const item of [invalid,blocked])assert.equal(item.headers.get('cache-control'),'no-store')
  for(const method of ['GET','HEAD']){
    const cached=await read('/readme.txt',304,{method,headers:{'if-none-match':'"x,y", W/'+tag,range:'bytes=99-'}})
    assert.equal(cached.headers.get('etag'),tag)
    assert.equal(cached.result,'')
  }
  // A redirect decision takes priority. An ineligible redirect returns
  // this exact file, with the conditions captured before the V8 round trip.
  await read('/logo.txt',307,{location:'/docs/new'+end,headers:{range:'bytes=-4','if-none-match':'*'}})
  assert.equal((await read('/logo.txt?ignored=%250a',206,{headers:{range:'bytes=-4'}})).result,'logo')
  await read('/logo.txt?ignored=%250a',304,{headers:{'if-none-match':'*'}})
  const weak=(await read('/bulk.txt',200,{headers:{'accept-encoding':'identity'}})).headers.get('etag')
  assert.match(weak,/^W\/"[A-Za-z0-9_-]{43}"$/)
  for(const encoding of ['identity','gzip']){
    const headers={'accept-encoding':encoding,range:'bytes=12-34'}
    const reply=await read('/bulk.txt',200,{headers})
    assert.equal(reply.result,'vessel-public-'.repeat(16384))
    assert.equal(reply.headers.get('etag'),weak)
    assert.equal(reply.headers.get('content-encoding'),encoding==='identity'?null:'gzip')
    assert.equal(reply.headers.get('accept-ranges'),null)
    assert.match(reply.headers.get('vary'),/accept-encoding/i)
    await read('/bulk.txt',304,{headers:{...headers,'if-none-match':weak}})
    await read('/bulk.txt',412,{headers:{...headers,'if-match':weak.slice(2)}})
  }
  assert.equal((await read('/zero.bin',200,{headers:{range:'bytes=0-'}})).result,'')
  if(policy==='ignore')await checkRanges(server.url,downloadFiles(),engine)
  assert.equal((await read('/icon'+end,200)).result,'no extension')
  if(policy!=='ignore'){
    await redirect('/readme.txt/',308,'/readme.txt')
    await redirect('/icon'+(end?'':'/'),308,'/icon'+end)
    // Redirect validation rejects this query. Return only the originally
    // selected file, preserving both the body and compression negotiation.
    for(const encoding of ['identity','gzip'])
      assert.equal((await read('/bulk.txt/?x=%0d',200,{headers:{'accept-encoding':encoding}})).result,
        'vessel-public-'.repeat(16384))
  }
  if(browser && policy==='always'){
    const page=await browser.newPage()
    page.setDefaultTimeout(6500)
    const warnings=watchErrors(page)
    try {
      await page.goto(server.url+'/docs/new/')
      await page.locator('html[data-bless-ready=true]').waitFor()
      for(const [label,title] of [['Docs','a / b'],['Missing','Missing 404'],['Failure','Failure 500']]){
        await page.getByRole('link',{name:label}).click()
        await page.getByRole('heading',{name:title}).waitFor()
        await page.goBack()
        await page.getByRole('heading',{name:'Literal'}).waitFor()
        visits.push(label)
      }
      await page.getByRole('link',{name:'Docs'}).click()
      await page.getByRole('heading',{name:'a / b'}).waitFor()
      const sent=[]
      page.on('request',r=>{if(r.method()==='POST')sent.push(r.resourceType())})
      await page.getByRole('button',{name:'Fail save'}).click()
      await page.getByRole('heading',{name:'Failure 500'}).waitFor()
      assert.deepEqual(sent,['fetch'])
      visits.push('Failed form')
      await page.goto(server.url+'/docs/new/')
      await page.locator('html[data-bless-ready=true]').waitFor()
      const partner=[]
      await page.route('https://partner.invalid/**',route=>{
        partner.push(route.request().resourceType())
        return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Partner</title><h1>Order complete</h1>'})
      })
      await page.getByRole('link',{name:'Partner'}).click()
      await page.getByRole('heading',{name:'Order complete'}).waitFor()
      assert.equal(page.url(),'https://partner.invalid/thanks?cart=5#done')
      assert.deepEqual(partner,['document'])
      visits.push('Partner')
      assert.deepEqual(warnings,[])
    } finally {await page.close()}
  }
  console.log('Verified',replies.length,'routing responses',engine,policy,build)
  return {engine,visits,replies}
}

// Cross-build on the developer host. Send only the executable and its
// external test driver to an unprivileged, networkless test container.
function runLinux(target,report,policy){
  const host=json(join(root,'native/prebuilt/manifest.json')).hosts[target]
  assert.equal(report.hostSha256,host.sha256)
  const platform=target==='linux-arm64'?'linux/arm64':'linux/amd64'
  const image=text(join(root,'tools/npm/template/Dockerfile.vercel')).match(/^FROM (\S+) AS base$/m)[1]
  copyFileSync(join(root,'standalone/tests/service.mjs'),join(cwd,'service.mjs'))
  copyFileSync(join(root,'tests/public-downloads.mjs'),join(cwd,'public-downloads.mjs'))
  writeFileSync(join(cwd,'check.mjs'),`
    import assert from 'node:assert/strict'
    import { createHash } from 'node:crypto'
    import { readFileSync, mkdirSync } from 'node:fs'
    import { launch } from './service.mjs'
    import { checkRanges, downloadFiles } from './public-downloads.mjs'
    assert.equal(process.arch,${JSON.stringify(target.slice(6))})
    assert.equal(createHash('sha256').update(readFileSync('parity')).digest('hex'),${JSON.stringify(report.sha256)})
    const accepts=${JSON.stringify(accepts)}, nav=${JSON.stringify(nav)}, browser=null
    ${exercise}
    ${checkDatabase}
    mkdirSync('empty')
    const server=await launch('parity',{cwd:'empty',workers:2,env:{SITE_PHASE:'live'}})
    try{
      await exercise(server,'standalone',${JSON.stringify(policy)},${JSON.stringify(report.build)})
      if(${policy==='ignore'})await checkDatabase(server,${JSON.stringify(host)})
    }finally{await server.stop()}
  `)
  const input=execFileSync('tar',['--format=ustar','-cf','-','parity','service.mjs','check.mjs','public-downloads.mjs'],
    {cwd,maxBuffer:80<<20,env:{...process.env,COPYFILE_DISABLE:'1'}})
  console.log('Cross-target',target,report.sha256)
  execFileSync('docker',['run','--rm','--network=none','--pull=never','--platform',platform,'--read-only',
    '--cap-drop=ALL','--security-opt=no-new-privileges','--user=65532:65532','--tmpfs=/tmp:rw,exec,mode=1777,size=128m',
    '--workdir=/tmp','-i',image,'sh','-ec','tar -xf - && node check.mjs'],
    {input,stdio:['pipe','inherit','inherit'],timeout:90000})
}

try{
  const bin=testSDK(app)
  mkdirSync(join(app,'app'))
  addDatabaseCheck(app)
  copyFileSync(join(root,'tests/fixture/tsconfig.json'),join(app,'tsconfig.json'))
  mkdirSync(cwd)
  if(withBrowser)browser=await testBrowser()
  const record={node:process.version,browser:browser?.version(),policies:[],rejections:[]}
  let priorTags=new Map(),transitions=0
  for(const policy of ['always','never','ignore']){
    writeFixture(policy)
    function compile(target){
      command(app,['build','--standalone','--offline',...(target?['--target',target]:[])],env,bin)
      const report=json(join(app,'.vessel/build/standalone.json'))
      copyFileSync(join(app,'dist/parity'),exe)
      assert.equal(digest(exe),report.sha256)
      return report
    }
    if(linux){
      for(const target of ['linux-arm64','linux-x64']){
        const {filename}=json(join(root,'.work/npm-release/manifest.json')).runtimes[target]
        copyFileSync(join(root,'.work/npm-release',filename),join(app,'vendor',filename))
        runLinux(target,compile(target),policy)
      }
      continue
    }
    const report=compile()
    const {build,target,version,hostSha256,js,sha256,prerender}=report
    const row={policy,build,target,version,hostSha256,js,sha256,prerender,servers:[]}
    record.policies.push(row)
    const detail=explain(app,'/read/one'+(policy==='always'?'/':''),env,bin).build
    assert.equal(detail.prerender.eligible,true)
    assert.equal(detail.id,report.build)
    assert.equal(report.prerender.pages,2)
    assert.deepEqual(detail.executable.prerender,report.prerender)
    assert.ok(report.prerender.bytes>370000)
    assert.equal(explain(app,'/read/one?preview',env,bin).build.prerender.eligible,false)
    const tags=new Map()
    for(const engine of ['standalone','blood','node']){
      const server=engine==='standalone'?await launch(exe,{cwd,env:{SITE_PHASE:'live'}})
        :await serve(app,{env:{...env,SITE_PHASE:'live'},bin,engine})
      try{
        const result=await exercise(server,engine,policy,report.build)
        if(row.servers.length)assert.deepEqual(result.replies,row.servers[0].replies)
        tags.set(engine,await checkReplacement(server,engine,policy[0],priorTags))
        transitions+=priorTags.size
        row.servers.push(result)
        if(engine==='standalone' && policy==='ignore')
          await checkDatabase(server,json(join(root,'native/prebuilt/manifest.json')).hosts[report.target])
      } finally{await server.stop()}
    }
    assert.equal(tags.size,3)
    priorTags=tags
  }
  if(!linux){
    assert.equal(transitions,18)
    console.log('Verified',transitions,'public download transitions between builds')
    const path=join(app,'dist/parity')
    const previous=digest(path)
    const file='app/read/[...pieces]/page.tsx'
    const source=text(join(app,file))
    for(const [code,reason] of [
      [source.replace('const user=',"headers.set('Set-Cookie','trial=private');const user=")
        .replace('request,params','request,params,headers'),/response header set-cookie/],
      [source.replace('export function generateStaticParams','function generateStaticParams'),/generateStaticParams/],
      [source.replace("pieces:['one']","pieces:['café','two']"),/Duplicate, shadowed/]
    ]){
      put(file,code)
      assert.throws(()=>command(app,['build','--standalone','--offline'],env,bin),reason)
      assert.equal(digest(path),previous)
      assert.equal(json(join(app,'.vessel/build/standalone.json')).sha256,previous)
      record.rejections.push({reason:reason.source,retained:previous})
    }
    const prior=await launch(path,{cwd})
    try{
      const res=await prior.get('/read/one',{headers:nav})
      assert.equal(res.headers.get('x-bless-cache'),'prerender')
      assert.equal((await res.json()).data.name,'built one visitor')
    }finally{await prior.stop()}
    console.log('Three rejected builds preserved the previous executable and its page archive')
    if(output){
      record.sdk=json(join(root,'.work/npm-release/manifest.json')).framework.integrity
      record.restored=previous
      writeFileSync(output,JSON.stringify(record)+'\n',{flag:'wx'})
    }
  }
} finally{
  await browser?.close()
  rmSync(home,{recursive:true,force:true})
}
