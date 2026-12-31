// The production CLI checks inert, format-1 fixtures. No fixture is run.
// Keep the marker, metadata and signature cases small enough for every CI job.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { assemble, prepareHost } from '../tools/npm/sdk/src/standalone/executable.mjs'
import { payload } from '../tools/npm/sdk/src/standalone/payload.mjs'

const target='linux-arm64', version='0.0.0-test', build='0123456789abcdef'
const block=256*1024
const digest=data=>createHash('sha256').update(data).digest('hex')
const emit=(file,data)=>fs.writeFileSync(file,JSON.stringify(data)+'\n')

async function fixture(t,{marker=block-1,prerender,trailer=40}={}){
  const dir=fs.mkdtempSync(join(tmpdir(),'vessel-verify-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const bin=join(dir,'bin'), lib=join(dir,'src/standalone'), output=join(dir,'.vessel/build')
  for(const name of [bin,lib,output])fs.mkdirSync(name,{recursive:true})
  for(const name of ['terminal.mjs','vessel.mjs'])
    fs.copyFileSync(new URL('../tools/npm/'+name,import.meta.url),join(bin,name))
  fs.copyFileSync(new URL('../tools/npm/sdk/src/standalone/executable.mjs',import.meta.url),join(lib,'executable.mjs'))
  emit(join(dir,'package.json'),{version})

  const bytes=Buffer.alloc(block*2+139,42)
  bytes.writeUInt32LE(0x464c457f)
  bytes.write('BLESS-SINGLE-EXECUTABLE!',marker)
  const descriptor={sha256:digest(bytes),locator:marker}
  const original=join(dir,'base'), file=join(dir,'copy')
  fs.writeFileSync(original,bytes)
  const ready=prepareHost(original,file,false,descriptor)
  const info={format:1,target,version,engine:'standalone',name:'fixture',build,routes:1,files:0,
    sizes:{routes:3,server:block+11,licenses:5},...(prerender?{prerender}:{})}
  const data=payload([Buffer.from('abc'),Buffer.alloc(info.sizes.server,7),Buffer.from('hello'),
    Buffer.from(JSON.stringify(info,null,2)+'\n')])
  const built=assemble(file,data,false,descriptor,ready)
  fs.appendFileSync(file,Buffer.alloc(trailer,31))
  const contents=fs.readFileSync(file)
  const receipt={...info,...built,bytes:contents.length,sha256:digest(contents),output:'dist/fixture',hostSha256:descriptor.sha256}
  emit(join(bin,'runtimes.json'),{[target]:{version,hostSha256:descriptor.sha256}})
  emit(join(output,'manifest.json'),{id:build,routes:[{}],assets:[],prerendered:Array(prerender?.pages??0).fill({})})
  const report=join(output,'standalone.json')
  emit(report,receipt)
  const {verifyExecutable}=await import(pathToFileURL(join(lib,'executable.mjs')))
  function check(){
    const before=process.cwd()
    process.chdir(dir)
    try{return verifyExecutable(file,target,version)}finally{process.chdir(before)}
  }
  const cli=(...args)=>spawnSync(process.execPath,[join(bin,'vessel.mjs'),'verify',file,...args],{
    cwd:dir,env:{PATH:process.env.PATH,HOME:dir},encoding:'utf8',timeout:10000
  })
  return {check,cli,receipt,report,file,contents,built}
}

test('verify can require request-time rendering even when a normal build has zero snapshots',async t=>{
  for(const prerender of [undefined,{pages:1,bytes:24},{disabled:true,pages:1,bytes:24},{disabled:true,pages:0,bytes:0}]){
    const {cli,receipt}=await fixture(t,{prerender})
    const plain=cli('--json')
    assert.equal(plain.status,0,plain.stderr)
    assert.equal(JSON.parse(plain.stdout).sha256,receipt.sha256)
    const required=cli('--json','--target',target,'--no-prerender')
    if(prerender?.disabled&&prerender.pages===0){
      assert.equal(required.status,0,required.stderr)
      assert.deepEqual(JSON.parse(required.stdout),JSON.parse(plain.stdout))
      assert.equal(JSON.parse(required.stdout).prerenderDisabled,true)
    }else{
      assert.equal(required.status,1)
      assert.equal(required.stdout,'')
      assert.match(required.stderr,/build --standalone --no-prerender/)
    }
  }
})

test('verify reads the host and payload once apart from short metadata and marker checks',async t=>{
  const {check,receipt,file}=await fixture(t)
  const open=fs.openSync,read=fs.readSync
  let input,total=0
  t.mock.method(fs,'openSync',function(path,...args){
    const fd=open.call(this,path,...args)
    if(path===file)input=fd
    return fd
  })
  t.mock.method(fs,'readSync',function(fd,buf,offset,length,position){
    if(fd!==input)return read.apply(this,arguments)
    const used=read.call(this,fd,buf,offset,Math.min(length,32749),position)
    total+=used
    return used
  })
  syncBuiltinESMExports()
  try{
    assert.equal(check().sha256,receipt.sha256)
    assert.ok(total>=receipt.bytes && total<receipt.bytes+8192,'Unexpected read volume '+total+' for '+receipt.bytes+' bytes')
  }finally{t.mock.restoreAll();syncBuiltinESMExports()}
})

for(const [marker,trailer] of [[block-21,0],[block-1,37],[block,block+17],[2*block+16,10]]){
  test('check the complete file and embedded data at marker '+marker,async t=>{
    const {check,receipt,report,file,contents,built}=await fixture(t,{marker,trailer})
    assert.equal(check().sha256,receipt.sha256)
    for(const pos of [9,marker,receipt.hostBytes+22,...(trailer?[built.bytes,contents.length-1]:[])]){
      const changed=Buffer.from(contents)
      changed[pos]^=1
      fs.writeFileSync(file,changed)
      assert.throws(check,/checksum|contents/)
      if(pos===receipt.hostBytes+22){
        // Recompute the outer digest only. Payload validation must still fail.
        emit(report,{...receipt,sha256:digest(changed)})
        assert.throws(check,/checksum|contents/)
        emit(report,receipt)
      }
    }
    fs.writeFileSync(file,contents)
    emit(report,{...receipt,prerender:{disabled:true,pages:0,bytes:0}})
    assert.throws(check,/checksum|contents/)
    for(const hostBytes of [null,0,marker,receipt.hostBytes+1,receipt.bytes,2**36]){
      emit(report,{...receipt,hostBytes})
      assert.throws(check,/checksum|contents|report/)
    }
    emit(report,receipt)
    assert.equal(check().sha256,receipt.sha256)
  })
}
