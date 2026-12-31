// Only the npm SDK ships the standalone verifier. Use the packed CLI and
// verify a copied file without starting it or consulting the runtime cache.
import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readSync, rmSync, symlinkSync, truncateSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { command, digest, json, root, text } from './support.mjs'
import { testSDK } from './test-sdk.mjs'

const home=mkdtempSync(join(root,'.work/package-check-'))
const app=join(home,'crate'),copy=join(home,'replica'),link=join(home,'redirect')
const env={HOME:home,PATH:process.env.PATH,VESSEL_RUNTIME_CACHE:join(home,'cache'),npm_config_offline:'true'}
const current=process.platform+'-'+process.arch
const other=current==='linux-x64'?'linux-arm64':'linux-x64'
try{
  const bin=testSDK(app)
  const run=(...args)=>command(app,args,env,bin)
  const fail=(args,match)=>assert.throws(()=>run(...args),e=>{
    assert.equal(e.status,1)
    assert.match(String(e.stderr),match)
    assert.doesNotMatch(String(e.stdout),/verified/i)
    return true
  })
  const verify=(...opts)=>JSON.parse(run('verify',...opts,'--json'))
  const dir=join(app,'.vessel/build')
  const report=join(dir,'standalone.json')
  const missing=/build --standalone/
  fail(['verify'],missing)
  mkdirSync(join(app,'app'))
  writeFileSync(join(app,'app/page.tsx'),'export default function Home(){return <h1>Private release check</h1>}')
  copyFileSync(join(root,'tests/fixture/tsconfig.json'),join(app,'tsconfig.json'))
  run('build','--standalone','--offline')
  const prior=text(report), receipt=json(report), file=join(app,receipt.output)
  assert.equal(receipt.sha256,digest(file))
  assert.equal(receipt.target,current)
  copyFileSync(file,copy)
  const expected=verify()
  assert.equal(expected.sha256,receipt.sha256)
  assert.equal(expected.build,receipt.build)
  assert.equal(expected.target,current)
  assert.equal(expected.version,receipt.version)
  assert.equal(expected.bytes,receipt.bytes)
  assert.equal(expected.hostSha256,receipt.hostSha256)
  assert.equal(expected.runtime,json(join(root,'.work/npm-release/manifest.json')).runtimes[current].version)
  assert.equal(expected.prerendered,0)
  assert.equal(expected.prerenderDisabled,false)
  assert.equal(expected.verified,true)
  assert.equal(expected.inputs,undefined)
  assert.match(run('verify'),/Verified/)
  assert.match(run('verify','--help'),/--target/)
  assert.match(run('verify','--help'),/--no-prerender/)
  fail(['verify',copy,'--json','--no-prerender'],/build --standalone --no-prerender/)
  assert.deepEqual(verify(copy,'--target',current),expected)
  fail(['verify','--target',other],/target/i)
  fail(['verify',copy,copy],/vessel verify/)
  fail(['verify','--port','1'],/vessel verify/)
  symlinkSync(copy,link)
  fail(['verify',link],/file|link|ELOOP/i)
  fail(['verify',dir],/file/i)
  chmodSync(copy,0o600)
  fail(['verify',copy],/executable|permission/i)
  chmodSync(copy,0o755)
  const fd=openSync(copy,'r+')
  try{
    for(const at of [8,receipt.hostBytes+61]){
      const one=Buffer.alloc(1)
      assert.equal(readSync(fd,one,0,1,at),1)
      one[0]^=1
      assert.equal(writeSync(fd,one,0,1,at),1)
      fail(['verify',copy],/checksum|changed|digest/i)
      one[0]^=1
      assert.equal(writeSync(fd,one,0,1,at),1)
    }
  }finally{closeSync(fd)}
  assert.deepEqual(verify(copy),expected)
  truncateSync(copy,receipt.bytes-1)
  fail(['verify',copy],/size|length|bytes/i)
  for(const change of [{build:'old'},{files:receipt.files+1},{version:'0.0.0'},{sizes:null},{target:other},{output:'../replica'},{hostSha256:'0'.repeat(64)}]){
    writeFileSync(report,JSON.stringify({...receipt,...change}))
    fail(['verify'],/report|build|target|runtime/i)
  }
  // Matching the outer digest alone cannot certify a different app or
  // target in the report. Validate the embedded metadata as well.
  for(const change of [{payload:1^receipt.payload},{js:'old'},
    {prerender:{disabled:true,pages:0,bytes:0}},
    {sizes:{...receipt.sizes,server:receipt.sizes.server+1}}]){
    writeFileSync(report,JSON.stringify({...receipt,...change}))
    fail(['verify'],/checksum|changed|digest/i)
  }
  writeFileSync(report,prior)
  const cache=env.VESSEL_RUNTIME_CACHE=join(home,'empty')
  assert.deepEqual(verify(),expected)
  assert.equal(existsSync(cache),false)
  assert.equal(text(report),prior)
  assert.equal(digest(file),receipt.sha256)
  run('build','--standalone','--offline','--no-prerender')
  const live=verify('--target',current,'--no-prerender')
  assert.equal(live.prerenderDisabled,true)
  assert.equal(live.prerendered,0)
  assert.deepEqual(live,verify())
  fail(['verify',copy,'--no-prerender'],/length|size|checksum|changed/i)
  run('build')
  fail(['verify',file],missing)
  const packed=json(join(root,'.work/npm-release/manifest.json'))
  for(const target of Object.keys(packed.runtimes)){
    if(target===current||target==='darwin-arm64')continue
    const item=packed.runtimes[target]
    copyFileSync(join(root,'.work/npm-release',item.filename),join(app,'vendor',item.filename))
    run('build','--standalone','--target',target,'--offline')
    const checked=verify('--target',target)
    assert.equal(checked.target,target)
    assert.equal(checked.sha256,digest(file))
    assert.equal(checked.hostSha256,item.hostSha256)
    assert.equal(checked.runtime,item.version)
    fail(['verify','--target',current],/target/i)
    console.log('Cross-verified',target,checked.sha256)
  }
  console.log('Verified packed standalone receipt, copied bytes, target, file mode, changes and rebuild',current,receipt.sha256)
}finally{rmSync(home,{recursive:true,force:true})}
