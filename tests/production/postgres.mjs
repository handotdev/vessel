// Optional real driver exercise. PostgreSQL exposes no host port, shares
// only loopback with a disposable runner and has no persistent volume.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { build, command, eventually, json, root, text } from '../support.mjs'
import { checked, testSDK, websiteSDK } from '../test-sdk.mjs'
import { certificate } from './proxy.mjs'
import { paired } from './compare.mjs'
import { verifyDatabase } from './postgres/audit.mjs'

const {values:{from,output:receipt,load,pilot,retention,compare,check}}=parseArgs({options:{
  from:{type:'string'},output:{type:'string'},load:{type:'boolean'},pilot:{type:'boolean'},
  retention:{type:'boolean'},compare:{type:'boolean'},check:{type:'string'}
}})
const extended=Boolean(load||pilot)
assert.ok(!(load&&pilot),'Use either --pilot or --load')
assert.ok(!(retention&&compare),'Use either --retention or --compare')
if(check)assert.ok(from&&!extended&&!receipt,'Use --check with --from and an existing full report')
else if(extended)assert.ok(from&&receipt&&!existsSync(receipt),'Supply --from and a new --output with --load or --pilot')
else assert.ok(!from&&!receipt&&!retention&&!compare,'Use --load or --pilot for a version upgrade')

const base=join(import.meta.dirname,'postgres')
const dbImage='postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325'
const nodeImage=text(join(root,'tools/npm/template/Dockerfile.vercel')).match(/^FROM (\S+) AS base$/m)[1]
function verify(data){
  const stage=join(root,'.work/npm-release'),candidate=json(join(stage,'manifest.json'))
  const {manifest:previous,sdkDir}=websiteSDK(from)
  checked(sdkDir,previous.framework)
  checked(stage,candidate.framework)
  const pg=json(join(base,'package.json')).dependencies.pg
  const result=verifyDatabase(data,{compare,retention,previous,candidate,dbImage,nodeImage,pg})
  console.log('Checked PostgreSQL',result)
  if(result.blocked?.length)process.exitCode=1
}
if(check){
  verify(json(check))
  process.exit(process.exitCode??0)
}
const docker=(args,options={})=>execFileSync('docker',args,{
  timeout:90000,encoding:'utf8',maxBuffer:2<<20,...options
}).trim()
const home=mkdtempSync(join(root,'.work/postgres-'))
const env={PATH:process.env.PATH,HOME:home,CI:'true',npm_config_offline:'true',VESSEL_RUNTIME_CACHE:join(home,'cache')}
const app=join(home,'trial')
let id
try {
  const bin=testSDK(app)
  const folder=join(app,'app/picks')
  mkdirSync(folder,{recursive:true})
  copyFileSync(join(base,'page.tsx'),join(folder,'page.tsx'))
  const source=text(join(base,'pool.server.ts'))
  // Check pg itself first. Neither the shutdown hook nor the independent
  // file marker should be allowed to mask a missing driver diagnostic.
  writeFileSync(join(folder,'pool.server.ts'),source
    .replace(/import .* from "(node:fs|vessel-react\/server)"\n/g,'')
    .replace(/onShutdown\(async[\s\S]*?\n}\)/,''))
  copyFileSync(join(root,'tests/fixture/tsconfig.json'),join(app,'tsconfig.json'))
  copyFileSync(join(root,'tests/support.mjs'),join(app,'support.mjs'))
  copyFileSync(join(base,'check.mjs'),join(app,'check.mjs'))
  const pkgs=json(join(base,'package.json'))
  writeFileSync(join(app,'package.json'),JSON.stringify({...json(join(app,'package.json')),dependencies:pkgs.dependencies}))
  cpSync(join(base,'node_modules'),join(app,'node_modules'),{recursive:true})
  // Loading this driver in V8 would require Node TCP sockets. A clear
  // diagnostic is a prerequisite, even when regular builds succeed.
  assert.throws(()=>command(app,['build','--standalone','--offline'],env,bin),error=>{
    console.log('Embedded compatibility check',String(error.stderr).slice(0,480))
    return /\bpg\b.*Node\.js.*TCP/.test(error.stderr) && /app\/picks\/page\.tsx → app\/picks\/pool\.server/.test(error.stderr) &&
      /npx vessel build --runtime node and npm start/.test(error.stderr) && !/named ESM import from "fs"/.test(error.stderr)
  })
  copyFileSync(join(base,'pool.server.ts'),join(folder,'pool.server.ts'))
  // Keep the sampling timer out of the normal benchmark on both SDKs.
  if(retention)appendFileSync(join(folder,'pool.server.ts'),'\n'+text(join(base,'sample.ts')))
  writeFileSync(join(app,'vessel.config.json'),JSON.stringify({runtime:'auto'}))
  build(app,env,bin)
  const output=join(app,'.vessel/build')
  const manifest=json(join(output,'manifest.json'))
  assert.equal(manifest.runtime.policy,'auto')
  assert.equal(manifest.runtime.selected,'node')
  assert.ok(manifest.runtime.reasons.some(r=>r.chain?.at(-1)==='pg'&&r.message.includes('TCP')))
  assert.ok(manifest.runtime.reasons.some(r=>r.chain?.at(-1)==='vessel-react/server'))
  console.log('Runtime decision',manifest.runtime.selected,manifest.runtime.reasons.map(r=>r.message))
  for(const file of manifest.assets.filter(f=>f.path.endsWith('.js')))
    assert.doesNotMatch(text(join(output,file.file)),/INSERT INTO journal|127\.0\.0\.1|node-postgres|SELECT owner,revision|pg-pool/)
  const files=['package.json','node_modules','.vessel/build']
  const members=[...files,'support.mjs','check.mjs']
  if(extended){
    const earlier=websiteSDK(from,{runtimeTarget:process.platform+'-'+process.arch})
    const prior=join(home,'older','trial')
    const previousBin=testSDK(prior,earlier)
    for(const item of ['app','tsconfig.json','package.json'])
      cpSync(join(app,item),join(prior,item),{recursive:true})
    cpSync(join(base,'node_modules'),join(prior,'node_modules'),{recursive:true})
    build(prior,env,previousBin)
    for(const file of files)cpSync(join(prior,file),join(app,'previous',file),{recursive:true})
    const version=(folder,sdk)=>({version:sdk.version,sdk:sdk.framework.integrity,
      build:json(join(folder,'.vessel/build/manifest.json')).id})
    const pins={previous:version(prior,earlier.manifest),candidate:version(app,json(join(root,'.work/npm-release/manifest.json'))),
      revision:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()}
    assert.notEqual(pins.previous.sdk,pins.candidate.sdk)
    writeFileSync(join(app,'pins.json'),JSON.stringify(pins))
    certificate(app)
    const exercise=compare?'compare.mjs':'upgrade.mjs'
    copyFileSync(join(base,exercise),join(app,exercise))
    members.push(exercise,'previous','pins.json','tls/key','tls/cert')
    for(const file of ['tests/production/measure.mjs','tests/production/clock.mjs','tests/production/arrivals.mjs',
      'tests/production/proxy.mjs','bench/system.mjs','bench/fixture.mjs','bench/http.mjs','bench/shared/poster.svg']){
      mkdirSync(join(app,dirname(file)),{recursive:true})
      copyFileSync(join(root,file),join(app,file))
      members.push(file)
    }
  }
  const input=execFileSync('tar',['--format=ustar','-cf','-',...members],
    {cwd:app,maxBuffer:192<<20,env:{PATH:process.env.PATH,COPYFILE_DISABLE:'1'}})
  id=docker(['run','-d','--pull=never','--rm','--network=none','--tmpfs=/var/lib/postgresql/data:rw,size=384m',
    '-e','POSTGRES_USER=trial','-e','POSTGRES_DB=trial','-e','POSTGRES_HOST_AUTH_METHOD=trust',
    dbImage,'postgres','-c','listen_addresses=127.0.0.1','-c','max_connections=24'])
  assert.match(id,/^[0-9a-f]{64}$/)
  await eventually(()=>docker(['exec',id,'pg_isready','-U','trial','-d','trial','-h','127.0.0.1']).includes('accepting connections'),18000)
  const result=docker(['run','--rm','--pull=never','--network=container:'+id,'--read-only','--cap-drop=ALL',
    '--security-opt=no-new-privileges','--user=65532:65532','--tmpfs=/tmp:rw,exec,mode=1777,size=384m','--workdir=/tmp',
    '-i',nodeImage,'sh','-ec','tar -xf - && node check.mjs'+(extended?load?' load':' pilot':'')+
      (retention?' retention':compare?' compare':'')],
    {input,stdio:['pipe','pipe','inherit'],maxBuffer:12<<20,
      timeout:compare?(load?2700000:150000):(load?480000:90000)*(retention?4:1)})
  const data=JSON.parse(result)
  if(extended){
    assert.equal((compare?data.comparison:data.load).sessions,load?10000:400)
    if(retention)assert.equal(data.load.windows.length,4)
    if(compare){
      const trial=data.comparison
      assert.equal(trial.pairs.length,load?16:2)
      const sides=trial.pairs.flatMap(({A,B})=>[A,B])
      const count=k=>sides.reduce((total,side)=>total+side[k],0)
      trial.totals={submitted:count('submitted'),actions:count('actions'),effects:count('effects'),
        timed:sides.length*2*trial.sessions}
      trial.summary=paired(trial.pairs)
      trial.blocked=Object.keys(trial.summary).filter(k=>trial.summary[k].consistent)
      console.log('Matched PostgreSQL',trial.mode,trial.totals,'flags',trial.blocked)
    }
    writeFileSync(receipt,JSON.stringify({...data,dbImage,nodeImage,pg:pkgs.dependencies.pg},null,2)+'\n',{flag:'wx'})
    if(load)verify(json(receipt))
  }
  console.log('Verified PostgreSQL driver',pkgs.dependencies.pg,manifest.id,receipt??result)
} finally {
  try{if(id)docker(['rm','-f',id])}
  finally{rmSync(home,{recursive:true,force:true})}
}
