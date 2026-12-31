// Exercise diagnostics in the actual installer. A failed change must not
// replace either the running build's manifest or its executable.
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { command, digest, explain, json, root, text } from './support.mjs'
import { testSDK } from './test-sdk.mjs'

const {values:{output}}=parseArgs({options:{output:{type:'string'}}})
if(output)assert.ok(!existsSync(output),'Choose a fresh output path')
const home=mkdtempSync(join(root,'.work/compat-'))
const app=join(home,'reader')
const env={PATH:process.env.PATH,HOME:home,VESSEL_RUNTIME_CACHE:join(home,'cache'),npm_config_offline:'true'}
function put(name,contents){
  const path=join(app,name)
  mkdirSync(dirname(path),{recursive:true})
  writeFileSync(path,contents)
}

try {
  const bin=testSDK(app)
  copyFileSync(join(root,'tests/fixture/tsconfig.json'),join(app,'tsconfig.json'))
  const run=(...args)=>command(app,args,env,bin)
  const standalone=()=>run('build','--standalone','--offline')
  const args=['.vessel/build/manifest.json','dist/reader']
  const artifacts=()=>args.map(file=>digest(join(app,file)))
  const failures=[],routes=[]
  const failure=()=>{
    const previous=artifacts()
    let message
    assert.throws(standalone,error=>{
      message=String(error.stderr)
      console.log(message.slice(0,800))
      return error.status!==0&&/Node\.js/.test(message)
    })
    assert.deepEqual(artifacts(),previous)
    assert.ok(!message.includes(home))
    failures.push({previous,message:message.trim()})
    return message
  }
  put('app/audit/route.ts',`import { value } from "../../lib/audit.server"
    export function GET() {return new Response(value())}`)
  const library='lib/audit.server.ts'
  put(library,'export function value() {return "ok"}')
  standalone()
  const snapshot=explain(app,'/audit',env,bin).build
  const {build,target,version,hostSha256,js,sha256}=json(join(app,'.vessel/build/standalone.json'))
  assert.equal(digest(join(app,'dist/reader')),sha256)
  assert.match(snapshot.executable.js,/V8/)
  const matrix=[
    [`import { onShutdown } from 'vessel-react/server'
      export function value(){ onShutdown(()=>{});return "done" }`,/onShutdown.*Node\.js.*shutdown/i],
    [`import { readFileSync } from 'node:fs'
      export function value(){return readFileSync('data/version.txt','utf8')}`,/readFileSync.*literal.*node:fs\/promises/],
    [`import { createConnection } from 'node:net'
      export function value(){return String(createConnection)}`,/node:net.*TCP.*fetch/],
    [`import { Worker } from 'node:worker_threads'
      export function value(){return String(Worker)}`,/worker_threads.*Node\.js.*worker/i]
  ]
  for(const [code,reason] of matrix){
    put(library,code)
    const message=failure()
    assert.match(message,/app\/audit\/route\.ts → lib\/audit\.server\.ts/)
    assert.match(message,reason)
    assert.match(message,/npx vessel build --runtime node and npm start/)
  }
  put(library,'export function value() {return "ok"}')
  const guide=text(join(app,'node_modules/vessel-react/README.md'))
  const sample=title=>guide.split('## '+title)[1].split('```tsx\n')[1].split('```')[0]
  put('app/list/page.tsx',sample('Stream slower data with Suspense'))
  put('app/upload/page.tsx',sample('Read a file in a page action'))
  const message=failure()
  for(const [path,text] of [['list','Streaming HTML'],['upload','Multipart actions']]){
    assert.ok(message.includes(text+' in app/'+path+'/page.tsx'))
    assert.ok(message.includes('(/'+path+')'))
  }
  run('build')
  for(const [path,feature] of [['list','stream'],['upload','multipart']]){
    const detail=explain(app,'/'+path,env,bin).build
    assert.equal(detail.standalone.state,'requires-node')
    assert.deepEqual(detail.standalone.blockers.map(r=>r.feature),[feature])
    assert.match(run('explain','/'+path),/Node\.js.*npm run build and npm start/)
    routes.push({path,feature:detail.standalone.blockers[0].feature,state:detail.standalone.state})
  }
  assert.equal(explain(app,'/audit',env,bin).build.standalone.state,'unchecked')
  assert.equal(snapshot.standalone.state,'packaged')
  if(output){
    const sdk=json(join(root,'.work/npm-release/manifest.json')).framework.integrity
    writeFileSync(output,JSON.stringify({node:process.version,sdk,build,target,version,hostSha256,js,sha256,
      failures,routes,packaged:snapshot.standalone.state},null,2)+'\n',{flag:'wx'})
  }
  console.log('Verified deployment hints, import chains, both route blockers and atomic failure')
} finally {rmSync(home,{recursive:true,force:true})}
