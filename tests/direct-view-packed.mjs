// Run on the packed SDK. Compare fresh HTTP responses against React itself
// and exercise the fallback with the same loader and hostile-looking text.
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement as h } from 'react'
import { renderToString } from 'react-dom/server'
import { command, digest, json, root, serve } from './support.mjs'
import { testSDK } from './test-sdk.mjs'
import { launch } from '../standalone/tests/service.mjs'
import { nativeInventory } from '../tools/npm/stage-native.mjs'

const home=mkdtempSync(join(root,'.work/packed-body-'))
const app=join(home,'library'),cwd=join(home,'clean'),exe=join(cwd,'library')
const env={PATH:process.env.PATH,HOME:home,VESSEL_RUNTIME_CACHE:join(home,'cache'),npm_config_offline:'true'}
const caption='A "quote" \' & <script>literal</script>'
const cases=['plain','fallback']
let count=0

function fixture(kind){
  const folder=join(app,'app',kind,'[id]')
  mkdirSync(folder,{recursive:true})
  writeFileSync(join(folder,'page.tsx'),`
    import type { LoadContext, PageProps } from 'vessel-react'
    export function load({params}:LoadContext<'id'>){
      if(params.id==='gone')throw new Response(null,{status:404})
      if(params.id==='broken')throw Error('DO_NOT_PUBLISH_THIS_ERROR')
      return {label:${JSON.stringify(caption)}+params.id, count:0, unused:"NAVIGATION_ONLY"}
    }
    export default function Page({data}:PageProps<typeof load>){
      return <main className="record"><h1 title={data.label}>{data.count} {data.label}</h1>${kind==='fallback'?'<a href="/album">Open</a>':''}</main>
    }
  `)
}

async function check(server,engine,manifest){
  async function read(path,headers={},method='GET',status=200){
    const response=await server.get(path,{method,headers})
    assert.equal(response.status,status,path+' on '+engine)
    assert.equal(response.headers.get('x-bless-engine'),engine)
    assert.match(response.headers.get('cache-control'),/no-store/)
    count++
    return response
  }
  try {
    const nav={accept:'application/vnd.vessel+json','x-vessel-build':manifest.id,'sec-fetch-dest':'empty'}
    for(const kind of cases){
      const route=manifest.routes.find(r=>r.pattern==='/'+kind+'/[id]')
      assert.equal(route.direct,true)
      assert.equal(route.omitRequest,true)
      assert.equal(route.omitHeaders,true)
      assert.deepEqual(route.js,[])
      for(const id of ['café','<&>','0']){
        const path='/'+kind+'/'+encodeURIComponent(id)
        const label=caption+id
        const link=kind==='fallback'?h('a',{href:'/album'},'Open'):null
        const expected=renderToString(h('div',{id:'bless'},h('main',{className:'record'},h('h1',{title:label},0,' ',label),link)))
        const html=await (await read(path,{cookie:'private='+kind})).text()
        assert(html.includes(expected),html)
        assert.doesNotMatch(html,/<script|NAVIGATION_ONLY|DO_NOT_PUBLISH_THIS_ERROR/)
        assert.equal(await (await read(path,{},'HEAD')).text(),'')
        const data=await (await read(path,nav)).json()
        assert.equal(data.build,manifest.id)
        assert.deepEqual(data.data,{label,count:0,unused:'NAVIGATION_ONLY'})
        assert.deepEqual(await (await read(path,{...nav,'x-vessel-build':'old'})).json(),{reload:true})
      }
      for(const [key,status] of [['gone',404],['broken',500]]){
        const page=await read('/'+kind+'/'+key,{},'GET',status)
        assert.doesNotMatch(await page.text(),/DO_NOT_PUBLISH_THIS_ERROR|NAVIGATION_ONLY/)
      }
    }
  } finally {await server.stop()}
}

try {
  const bin=testSDK(app)
  copyFileSync(join(root,'tests/fixture/tsconfig.json'),join(app,'tsconfig.json'))
  cases.forEach(fixture)
  const dir=join(app,'.vessel/build')
  command(app,['build'],env,bin)
  const manifest=json(join(dir,'manifest.json'))
  for (const engine of ['node','blood'])await check(await serve(app,{engine,env,bin}),engine,manifest)
  command(app,['build','--standalone','--offline'],env,bin)
  const packed=json(join(dir,'standalone.json'))
  const output=json(join(dir,'manifest.json'))
  assert.equal(output.id,manifest.id)
  mkdirSync(cwd)
  copyFileSync(join(app,packed.output),exe)
  assert.equal(digest(exe),packed.sha256)
  assert.equal(packed.target,process.platform+'-'+process.arch)
  assert.equal(packed.hostSha256,nativeInventory().hosts[packed.target].sha256)
  assert.equal(packed.build,manifest.id)
  if(process.argv.includes('--verify')){
    const receipt=JSON.parse(command(app,['verify',exe,'--json'],env,bin))
    assert.equal(receipt.sha256,packed.sha256)
    assert.equal(receipt.hostSha256,packed.hostSha256)
  }
  assert.deepEqual(readdirSync(cwd),['library'])
  await check(await launch(exe,{cwd,env:{}}),'standalone',output)
  assert.equal(count,84)
  console.log('Verified',count,'packed HTML, HEAD, navigation, reload and error responses on three servers')
} finally {rmSync(home,{recursive:true,force:true})}
