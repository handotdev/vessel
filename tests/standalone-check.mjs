// A project can be checked before it has the runtime, a build directory
// or working snapshot data. The test only uses packed framework files.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {command,digest,json,root,text} from './support.mjs'
import {testSDK} from './test-sdk.mjs'
import {launch} from '../standalone/tests/service.mjs'

const {values}=parseArgs({options:{stage:{type:'string'},output:{type:'string'}}})
const stage=values.stage?resolve(values.stage):join(root,'.work/npm-release')
const pack=json(join(stage,'manifest.json'))
const home=mkdtempSync(join(root,'.work/check-standalone-'))
const app=join(home,'catalog')
const cache=join(home,'runtime')
const env={HOME:home,PATH:process.env.PATH,VESSEL_RUNTIME_CACHE:cache,CI:'true',
  npm_config_offline:'true',npm_config_registry:'http://127.0.0.1:1',NEVER_PRINT:'sample-private-value'}
const cases=[]
function put(file,code){
  mkdirSync(dirname(join(app,file)),{recursive:true})
  writeFileSync(join(app,file),code)
}

try{
  const bin=testSDK(app,{stage})
  copyFileSync(join(root,'tests/fixture/tsconfig.json'),join(app,'tsconfig.json'))
  const vendor=join(app,'vendor')
  renameSync(vendor,join(home,'saved-runtime'))
  const input='app/page.tsx'
  const page=`export const prerender=true
    export function load(){return {album:'First listen'}}
    export default function Page(){return <h1>Records</h1>}`
  put(input,page)
  put('app/listen/[...parts]/route.ts',`import {read} from "../../../lib/source.server"
    export async function GET(){return new Response(await read())}`)
  const library='lib/source.server.ts'
  const portable='export async function read(){return "radio"}'
  put(library,portable)

  const run=(...args)=>{
    const child=spawnSync(process.execPath,[bin,...args],{cwd:app,encoding:'utf8',env,timeout:60000})
    if(child.error)throw child.error
    assert.equal(child.signal,null)
    return child
  }
  const build=join(app,'.vessel/build')
  const exe=join(app,'dist/catalog')
  const artifacts=()=>[join(build,'manifest.json'),join(build,'standalone.json'),exe]
    .map(path=>existsSync(path)?digest(path):null)
  function check(name,pass){
    const before=artifacts()
    const result=run('check','--standalone','--json')
    assert.equal(result.status,pass?0:1,result.stderr||result.stdout)
    assert.deepEqual(artifacts(),before,name)
    const detail=JSON.parse(result.stdout)
    assert.equal(detail.version,pack.version)
    assert.equal(detail.state,pass?'linked':'blocked')
    assert.equal(detail.issues.length===0,pass)
    assert.ok(!result.stdout.includes(home))
    assert.ok(!result.stdout.includes('sample-private-value'))
    assert.ok(!readdirSync(join(app,'.vessel')).some(file=>file.startsWith('stage-')))
    cases.push({name,...detail})
    return detail
  }
  const linked=check('no runtime',true)
  assert.deepEqual(linked.routes.map(r=>r.pattern).sort(),['/','/listen/[...parts]'])
  assert.equal(linked.routes.find(r=>r.pattern==='/').prerender,true)
  assert.equal(linked.routes.find(r=>r.pattern!=='/').kind,'api')
  assert.ok(!existsSync(build)&&!existsSync(cache)&&!existsSync(join(app,'dist')))
  put(input,'throw new Error("should not initialize during a check")\n'+page)
  check('no module execution',true)
  put(input,page.replace('return {album:\'First listen\'}','throw new Error("no snapshot data yet")'))
  check('no snapshot execution',true)
  assert.ok(!existsSync(build)&&!existsSync(cache)&&!existsSync(join(app,'dist')))
  put(input,page)
  const usage=run('check','--help')
  assert.equal(usage.status,0)
  assert.match(usage.stdout,/check --standalone/)
  const preview=run('check')
  assert.equal(preview.status,0,preview.stderr)
  assert.match(preview.stdout,/Preview only.*npx vessel build --runtime auto/)
  const suggestion=JSON.parse(run('check','--json').stdout)
  assert.equal(suggestion.policySource,'preview')
  assert.equal(suggestion.applyCommand,'npx vessel build --runtime auto')
  assert.equal(suggestion.runtime.policy,'auto')
  assert.match(preview.stdout,/Blood \+ Node.js/)
  for(const flags of [['--runtime','bad'],['--standalone','extra'],['--standalone','--target','linux-x64'],['--standalone','--port','9000']]){
    const bad=run('check',...flags)
    assert.equal(bad.status,1)
    assert.match(bad.stderr,/check --standalone/)
  }
  const plain=run('check','--standalone')
  assert.equal(plain.status,0,plain.stderr)
  assert.match(plain.stdout,/2 routes/)
  assert.match(plain.stdout,/npx vessel build --standalone/)
  assert.ok(!existsSync(cache))

  renameSync(join(home,'saved-runtime'),vendor)
  command(app,['build','--standalone','--offline'],env,bin)
  const deployed=artifacts()
  assert.ok(deployed.every(Boolean))
  renameSync(vendor,join(home,'saved-runtime'))
  renameSync(cache,join(home,'initial-cache'))
  put(library,'import {connect} from "node:net";export async function read(){return String(connect)}')
  const blocked=check('unsupported import',false)
  const messages=blocked.issues.map(i=>i.message).join('\n')
  assert.match(messages,/app\/listen\/\[\.\.\.parts\]\/route\.ts → lib\/source\.server\.ts/)
  assert.match(messages,/node:net.*TCP.*fetch/)
  const documented=text(join(app,'node_modules/vessel-react/README.md'))
  const sample=title=>documented.split('## '+title)[1].split('```tsx\n')[1].split('```')[0]
  put('app/live/page.tsx',sample('Stream slower data with Suspense'))
  put('app/upload/page.tsx',sample('Read a file in a page action'))
  const all=check('two routes and an unsupported import',false)
  for(const [path,feature] of [['live','stream'],['upload','multipart']]){
    const issue=all.issues.find(r=>r.feature===feature)
    assert.equal(issue.file,'app/'+path+'/page.tsx')
    assert.equal(issue.pattern,'/'+path)
  }
  assert.ok(all.issues.some(r=>r.feature==='link'&&r.message.includes('node:net')))
  const managed=run('check','--json')
  assert.equal(managed.status,0,managed.stderr)
  const selected=JSON.parse(managed.stdout)
  assert.equal(selected.runtime.selected,'node')
  for(const feature of ['prerender','multipart','stream','import'])
    assert.ok(selected.runtime.reasons.some(issue=>issue.feature===feature),feature)
  assert.ok(selected.runtime.reasons.some(issue=>issue.chain?.at(-1)==='node:net'))
  assert.ok(!managed.stdout.includes(home)&&!managed.stdout.includes('sample-private-value'))
  const human=run('check','--standalone')
  assert.equal(human.status,1)
  for(const phrase of ['node:net','/upload','/live','Node.js'])assert.ok(human.stderr.includes(phrase),human.stderr)

  for(const folder of ['live','upload'])rmSync(join(app,'app',folder),{recursive:true})
  put(library,portable)
  put(input,page+'\nconst invalid:number="not a number"')
  const error=check('type error',false)
  assert.ok(error.issues.some(r=>r.feature==='build'&&r.message.includes('TS2322')))
  put(input,page.replace('Records','Recovered'))
  check('repaired',true)
  assert.deepEqual(artifacts(),deployed)
  assert.ok(!existsSync(cache))
  const server=await launch(exe,{cwd:home})
  try{
    const response=await server.get('/')
    assert.equal(response.status,200)
    assert.match(await response.text(),/<h1>Records<\/h1>/)
  }finally{await server.stop()}
  if(values.output)writeFileSync(values.output,JSON.stringify({sdk:pack.framework.integrity,cases,deployed},null,2)+'\n',{flag:'wx'})
  console.log('Verified',cases.length,'standalone checks before runtime installation and after a working release',pack.version)
}finally{rmSync(home,{recursive:true,force:true})}
