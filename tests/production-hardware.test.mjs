import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {bind,bundle} from './production/bundle-x64.mjs'
import {test} from 'node:test'
import {execute,fileHash,inspect,plans} from './production/run-x64.mjs'
import {checkMachine,timeline,review} from './production/check-x64.mjs'

function scratch(t){
  const path=mkdtempSync(join(tmpdir(),'vessel-receipts-'))
  t.after(()=>rmSync(path,{recursive:true,force:true}))
  return path
}
function fixture(folder){
  const title='run-x64.mjs'
  writeFileSync(join(folder,title),'// test only')
  const files=[title]
  mkdirSync(join(folder,'vessel'))
  const add=(plan,change=()=>{})=>{
    const name='vessel-linux-x64'+(plan==='release'?'':'-'+plan)+'.tar.gz'
    const active={id:'regular',host:'pinned',listener:'listener',version:'new-sdk',sdk:'next',runtime:{version:'candidate'},executable:plan}
    active.verified={verified:true,sha256:plan,hostSha256:'pinned',
      prerendered:Number(plan==='public'),prerenderDisabled:plan==='live'}
    const record={target:'linux-x64',version:'a'.repeat(40),
      builds:{previous:{sdk:'base',executable:'old',host:'before',listener:'old-listener',version:'old-sdk',runtime:{version:'old-runtime'}},new:active}}
    if(plan==='release')record.builds.stable=structuredClone(active)
    else record.compare=plan
    if(plan==='live')record.live={source:'same page'}
    change(record)
    writeFileSync(join(folder,'vessel/manifest.json'),JSON.stringify(record))
    execFileSync('tar',['-czf',name,'vessel/manifest.json'],{cwd:folder,env:{PATH:process.env.PATH,COPYFILE_DISABLE:'1'}})
    if(!files.includes(name))files.push(name)
    writeFileSync(join(folder,'SHA256SUMS'),files.map(f=>fileHash(join(folder,f))+'  '+f+'\n').join(''))
  }
  for(const plan of plans)add(plan)
  return add
}

test('hardware transfer binds all four plans to the same SDK, target, previous app and revision',t=>{
  const dir=scratch(t),add=fixture(dir)
  assert.deepEqual(inspect(dir).map(r=>r.plan),plans)
  for(const tamper of [
    r=>r.version='b'.repeat(40),r=>r.target='linux-arm64',r=>r.compare='public',
    r=>delete r.live,r=>r.builds.new.sdk='unexpected',r=>r.builds.new.host='wrong',
    r=>r.builds.new.verified.prerenderDisabled=false,r=>r.builds.previous.executable='different',
    r=>r.builds.new.id='different',r=>r.builds.new.verified.sha256='other'
  ]){
    add('live',tamper)
    assert.throws(()=>inspect(dir),assert.AssertionError)
  }
  add('live')
  const fingerprint=fileHash(join(dir,'SHA256SUMS'))
  assert.throws(()=>review(dir,dir,fingerprint+'0'),/original handoff/)
  writeFileSync(join(dir,'vessel-linux-x64-live.tar.gz'),'changed after sealing')
  assert.throws(()=>inspect(dir),/handoff file changed/)
})

test('a recorded regression keeps other comparisons and cannot turn green or overwrite results',t=>{
  const dir=scratch(t),out=join(dir,'out')
  const rows=plans.map(plan=>({plan,archive:plan,record:{
    version:'test',target:'linux-x64',compare:plan==='release'?undefined:plan
  }}))
  const ran=[]
  const launch=(plan,path)=>{
    ran.push(plan)
    const {record}=rows.find(row=>row.plan===plan)
    writeFileSync(path,JSON.stringify({compare:record.compare,target:record.target,host:{commit:record.version},
      passed:plan!=='live',nativeVerified:plan==='release'}))
    return Number(plan==='live')
  }
  assert.equal(execute(rows,out,launch),1)
  assert.deepEqual(ran,plans)
  const lines=readFileSync(join(out,'SHA256SUMS'),'utf8')
  for(const plan of plans)assert.ok(lines.includes(fileHash(join(out,plan+'.json'))+'  '+plan+'.json\n'))
  assert.throws(()=>execute(rows,out,launch),{code:'EEXIST'})
  assert.throws(()=>execute(rows,join(dir,'incomplete'),()=>1),{code:'ENOENT'})
  assert.throws(()=>execute(rows,join(dir,'mismatch'),(...args)=>1-launch(...args)),assert.AssertionError)
})

test('native returns reject Docker, translation, host changes and conflicting schedules',()=>{
  const release={host:{node:'v22.24.0',arch:'x64',os:'linux',cpu:'example'},machine:'x86_64',glibc:'glibc 2.39',markers:[]}
  checkMachine(release,release)
  for(const tamper of [r=>r.archive='local',r=>r.image='test',r=>r.markers=['qemu'],r=>r.host.node='v24',
    r=>r.machine='aarch64',r=>r.host.cpu='rosetta',r=>r.glibc='different']){
    const r=structuredClone(release)
    tamper(r)
    assert.throws(()=>checkMachine(r,release),assert.AssertionError)
  }
  let step=0
  const phase=()=>({start:new Date(++step*1000).toISOString(),wallMs:900,total:2})
  const sample=()=>({warmup:phase(),measured:phase()})
  const reports={release:{soaks:[{outcome:sample()},{outcome:sample()}]}}
  for(const plan of plans.slice(1))
    reports[plan]={measurements:[{readings:{pairs:[{order:'BA',B:sample(),A:sample()}]}}]}
  assert.equal(timeline(reports),32)
  reports.public.measurements[0].readings.pairs[0].order='AB'
  assert.throws(()=>timeline(reports),/overlapping/)
})

test('the producer matches every kit to both receipts and the operator can inspect the copy',t=>{
  const dir=scratch(t),output=join(dir,'sealed')
  fixture(dir)
  const input=inspect(dir)
  const receipt=key=>{
    const {sdk,version,host,listener,runtime}=input[0].record.builds[key]
    return {commit:input[0].record.version,
      release:{version,framework:{integrity:sdk},runtimes:{'linux-x64':runtime}},
      native:{hosts:{'linux-x64':{sha256:host}},listeners:{'linux-x64':listener}}}
  }
  const previous=receipt('previous'),current=receipt('new')
  for(const {path,archive} of input)writeFileSync(path+'.sha256',archive+'  '+basename(path)+'\n')
  const options={kits:dir,output,previous,current}
  assert.equal(bundle(options),fileHash(join(output,'SHA256SUMS')))
  const outputText=execFileSync(process.execPath,[join(output,'run-x64.mjs'),'--inspect'],{encoding:'utf8'})
  assert.match(outputText,/Verified 4 kits/)
  assert.throws(()=>bundle(options),{code:'EEXIST'})
  for(const tamper of [
    r=>r.commit='other',r=>r.native.listeners['linux-x64']='different',
    r=>r.release.framework.integrity='wrong',r=>r.native.hosts['linux-x64'].sha256='other',
    r=>r.release.runtimes['linux-x64'].version='wrong'
  ]){
    const modified=structuredClone(current)
    tamper(modified)
    assert.throws(()=>bind(input,previous,modified),assert.AssertionError)
  }
  assert.throws(()=>bind(input,current,current),assert.AssertionError)
  writeFileSync(input[0].path+'.sha256','bad digest')
  assert.throws(()=>bundle({...options,output:join(dir,'other')}),/Bad kit checksum/)
})
