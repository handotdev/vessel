// Compare the exact vendored install and cache-hit paths using a disposable
// local package. The fixture contains inert data and is never executed.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash,randomBytes} from 'node:crypto'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import test from 'node:test'

const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const sri=bytes=>'sha512-'+createHash('sha512').update(bytes).digest('base64')
const target=process.platform+'-'+process.arch
const tar=['/usr/bin/tar','/bin/tar'].find(program=>fs.existsSync(program))
const from=new URL('../tools/npm/sdk/src/standalone/',import.meta.url)
const version='0.0.0-local'

async function fixture(t,{damage}={}){
  const dir=fs.mkdtempSync(join(tmpdir(),'vessel-prefetch-'))
  const saved=process.env.VESSEL_RUNTIME_CACHE
  const cache=join(dir,'temporary cache')
  process.env.VESSEL_RUNTIME_CACHE=cache
  t.after(()=>{
    if(saved===undefined)delete process.env.VESSEL_RUNTIME_CACHE
    else process.env.VESSEL_RUNTIME_CACHE=saved
    fs.rmSync(dir,{recursive:true,force:true})
  })
  const sdk=join(dir,'sdk'),lib=join(sdk,'src/standalone'),runtime=join(dir,'package/runtime')
  for(const path of [lib,join(sdk,'bin'),runtime,join(dir,'vendor')])fs.mkdirSync(path,{recursive:true})
  for(const file of ['runtime.mjs','executable.mjs'])
    fs.copyFileSync(new URL(file,from),join(lib,file))
  const binary=randomBytes(518*1024+7),notices=Buffer.from('fixture')
  const host={framework:'Vessel',target,version,sha256:sha(binary),licenseSha256:sha(notices)}
  const manifest=JSON.stringify(host)
  fs.writeFileSync(join(runtime,'vessel'),damage==='host'?Buffer.alloc(binary.length):binary)
  fs.writeFileSync(join(runtime,'licenses.txt'),notices)
  fs.writeFileSync(join(runtime,'host.json'),manifest)
  const filename='runtime-local.tgz',path=join(dir,'vendor',filename)
  const archive=execFileSync(tar,['-czf','-','package/runtime'],{cwd:dir,env:{PATH:'/usr/bin:/bin',COPYFILE_DISABLE:'1'}})
  if(damage==='format')archive.fill(0x7f)
  const pin={name:'runtime-local',filename,version,size:archive.length,integrity:sri(archive),descriptor:sha(manifest)}
  if(damage==='archive')archive[archive.length-1]^=1
  fs.writeFileSync(path,archive)
  fs.writeFileSync(join(sdk,'bin/runtimes.json'),JSON.stringify({[target]:pin}))
  const api=await import(pathToFileURL(join(lib,'runtime.mjs')))
  const install=()=>api.runtime(dir,target,{offline:true})
  return {install,binary,cache,path,pin}
}

function monitor(t){
  const writes=[],whole=[],windows=[]
  const {openSync,closeSync,readFileSync,readSync,writeFileSync}=fs
  const hosts=new Set()
  t.mock.method(fs,'openSync',function(file,...args){
    const fd=openSync(file,...args)
    if(String(file).endsWith('/vessel'))hosts.add(fd)
    return fd
  })
  t.mock.method(fs,'closeSync',function(fd){
    hosts.delete(fd)
    return closeSync(fd)
  })
  t.mock.method(fs,'readFileSync',function(file,...args){
    if(String(file).endsWith('/vessel'))whole.push(file)
    return readFileSync(file,...args)
  })
  t.mock.method(fs,'readSync',function(fd,bytes,offset,length,at){
    const n=readSync(fd,bytes,offset,length,at)
    if(hosts.has(fd))windows.push(n)
    return n
  })
  t.mock.method(fs,'writeFileSync',function(file,...args){
    writes.push(file)
    return writeFileSync(file,...args)
  })
  syncBuiltinESMExports()
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports()})
  return {writes,whole,windows}
}

test('offline installation passes authenticated bytes directly to tar',{skip:!tar},async t=>{
  const {install,binary,cache,path,pin}=await fixture(t)
  const {writes}=monitor(t)
  const {template}=await install()
  assert.deepEqual(writes,[])
  assert.deepEqual(fs.readdirSync(cache),[target+'-'+pin.descriptor])
  assert.ok(fs.readFileSync(template).equals(binary))
  assert.equal(sri(fs.readFileSync(path)),pin.integrity)
})

test('the first prefetch and each cache hit verify the host in bounded reads',{skip:!tar},async t=>{
  const {install,binary}=await fixture(t)
  const {whole,windows}=monitor(t)
  const a=await install()
  const b=await install()
  assert.equal(a.template,b.template)
  assert.deepEqual(whole,[])
  // First verify the staging copy, then the installed winner, then the
  // cache hit. The compressed archive is a separate authenticated input.
  assert.ok(windows.every(n=>n>0&&n<=256*1024))
  assert.equal(windows.reduce((n,bytes)=>n+bytes,0),3*binary.length)
  const copy=Buffer.from(binary)
  copy[copy.length-1]^=1
  fs.writeFileSync(a.template,copy)
  await assert.rejects(install(),/Runtime checksum mismatch/)
})

for(const damage of ['host','archive']){
  test('an invalid '+damage+' leaves no cache entry or temporary copy',{skip:!tar},async t=>{
    const {install,cache}=await fixture(t,{damage})
    await assert.rejects(install(),damage==='host'?/Runtime checksum mismatch/:/Invalid bundled archive/)
    assert.deepEqual(fs.readdirSync(cache),[])
  })
}

test('a concurrent vendor replacement cannot change the selected archive',{skip:!tar},async t=>{
  const {install,binary,path,pin}=await fixture(t)
  const {readFileSync}=fs
  let selected=0
  try{
    t.mock.method(fs,'readFileSync',function(file,...args){
      const bytes=readFileSync(file,...args)
      if(file===path){
        selected++
        fs.writeFileSync(file,'changed after selection')
      }
      return bytes
    })
    syncBuiltinESMExports()
    const {template}=await install()
    assert.equal(selected,1)
    assert.ok(fs.readFileSync(template).equals(binary))
    assert.notEqual(sri(fs.readFileSync(path)),pin.integrity)
  }finally{
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('simultaneous offline installers accept one verified winner and leave no staging files',{skip:!tar},async t=>{
  const {install,cache,binary,pin}=await fixture(t)
  const [a,b]=await Promise.all([install(),install()])
  assert.equal(a.template,b.template)
  assert.ok(fs.readFileSync(a.template).equals(binary))
  assert.deepEqual(fs.readdirSync(cache),[target+'-'+pin.descriptor])
})

test('an authenticated archive that tar cannot read fails with no cache entry',{skip:!tar},async t=>{
  const {install,cache}=await fixture(t,{damage:'format'})
  await assert.rejects(install(),/Failed to unpack the checked archive/)
  assert.deepEqual(fs.readdirSync(cache),[])
})

test('replacing the cached file during a prefetch invalidates the result',{skip:!tar},async t=>{
  const {install,binary}=await fixture(t)
  const {template}=await install()
  const other=template+'.new'
  fs.writeFileSync(other,binary)
  const {readSync}=fs
  let switched=false
  try{
    t.mock.method(fs,'readSync',function(fd,bytes,offset,length,position){
      const n=readSync(fd,bytes,offset,length,position)
      if(!switched&&fs.fstatSync(fd).size===binary.length){
        fs.renameSync(other,template)
        switched=true
      }
      return n
    })
    syncBuiltinESMExports()
    await assert.rejects(install(),/runtime changed during verification/)
    assert.equal(switched,true)
  }finally{
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  assert.equal((await install()).template,template)
})
