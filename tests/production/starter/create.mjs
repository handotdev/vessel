// Local companion for a private Vessel release. The generator, build
// command, runtime and verifier below come from that release unchanged.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {constants,copyFileSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'

const kit=import.meta.dirname
const usage='Run node create.mjs [--auto] <new directory> or node create.mjs --check'
const auto=process.argv[2]==='--auto'
const arg=process.argv[auto?3:2]
const inspect=!auto&&arg==='--check'
assert.ok(process.argv.length===(auto?4:3)&&arg&&(inspect||!arg.startsWith('-')),usage)
const dest=resolve(arg)
if(!inspect)assert.ok(!lstatSync(dest,{throwIfNoEntry:false}),'Choose a new directory. Your files are untouched.')
const hash=(file,method='sha256',format='hex')=>{
  assert.ok(lstatSync(file).isFile(),file)
  return createHash(method).update(readFileSync(file)).digest(format)
}
const inputs=join(kit,'inputs.json')
assert.equal(hash(inputs),'REPLACE_WITH_LOCK_DIGEST','The kit inputs have changed')
const lock=JSON.parse(readFileSync(inputs,'utf8'))
const target=process.platform+'-'+process.arch
assert.ok(Object.hasOwn(lock.platforms,target),'This kit includes macOS arm64 and glibc Linux arm64 or x64')
const pin=lock.runtimes[target]
const installer=join(kit,'installer.tgz')
const runtime=join(kit,pin.filename)
const verify=(file,sri)=>assert.equal('sha512-'+hash(file,'sha512','base64'),sri,'Changed input '+file)
verify(installer,lock.installer)
verify(runtime,pin.integrity)
const deps=lock.platforms[target].map(id=>{
  assert.match(id,/^[a-f0-9]{128}$/)
  const source=join(kit,'packages',Buffer.from(id,'hex').toString('base64url')+'.tgz')
  assert.equal(hash(source,'sha512'),id,'Changed starter dependency')
  return {source,part:join(id.slice(0,2),id.slice(2,4),id.slice(4))}
})
console.log('Verified Vessel',lock.version,'runtime',pin.version,'and',deps.length,'starter packages for',target)
if(!inspect){
  const home=mkdtempSync(join(tmpdir(),'vessel-starter-'))
  const cache=join(home,'cache')
  const env={HOME:home,TMPDIR:home,PATH:process.env.PATH,CI:'true',npm_config_cache:cache,
    npm_config_offline:'true',npm_config_userconfig:'/dev/null',npm_config_globalconfig:join(home,'global.npmrc'),
    npm_config_update_notifier:'false',npm_config_audit:'false',npm_config_fund:'false',
    VESSEL_RUNTIME_CACHE:join(home,'runtime')}
  const run=(cmd,args,cwd=dest,quiet=false)=>execFileSync(cmd,args,{
    env,cwd,encoding:'utf8',stdio:quiet?['ignore','pipe','inherit']:'inherit'})
  const copy=(a,b)=>copyFileSync(a,b,constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE)
  try{
    for(const {source,part} of deps){
      const file=join(cache,'_cacache/content-v2/sha512',part)
      mkdirSync(dirname(file),{recursive:true})
      copy(source,file)
    }
    run('tar',['-xzf',installer],home)
    run(process.execPath,['package/bin/create-vessel-app.mjs',dest,'--offline'],home)
    const sdk=join(dest,'vendor/vessel-react.tgz')
    verify(sdk,lock.sdk)
    copy(runtime,join(dest,'vendor',pin.filename))
    const vessel=join(dest,'node_modules/.bin/vessel')
    assert.equal(run(vessel,['--version'],dest,true).trim(),lock.version)
    if(auto)writeFileSync(join(dest,'vessel.config.json'),'{"runtime":"auto"}\n',{flag:'wx'})
    run('npm',['run','check'])
    if(auto){
      run('npm',['run','build'])
      const manifest=JSON.parse(readFileSync(join(dest,'.vessel/build/manifest.json'),'utf8'))
      assert.deepEqual(manifest.runtime,{policy:'auto',selected:'standalone',reasons:[]})
    }else run(vessel,['build','--standalone','--offline','--no-prerender'])
    const app=JSON.parse(readFileSync(join(dest,'package.json'),'utf8'))
    const file=join(dest,'dist',app.name)
    const verified=JSON.parse(run(vessel,['verify',file,'--json'],dest,true))
    assert.equal(verified.verified,true)
    assert.equal(verified.target,target)
    assert.equal(verified.version,lock.version)
    assert.equal(verified.runtime,pin.version)
    assert.equal(verified.hostSha256,pin.hostSha256)
    assert.ok(verified.prerenderDisabled&&verified.prerendered===0)
    assert.equal(verified.sha256,hash(file))
    const quoted="'"+file.replaceAll("'","'\\''")+"'"
    console.log('\nVerified one executable. Start it on this computer with\n\n  '+quoted+' --host 127.0.0.1 --port 3000\n')
    console.log('SHA-256',verified.sha256)
    if(auto)console.log('Run npm start in the app directory. After an edit use npm run build and npm start. Check the selected runtime with npx vessel check.')
  }finally{rmSync(home,{recursive:true,force:true})}
}
