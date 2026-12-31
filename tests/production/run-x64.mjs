// Run only the trusted local kits. Check SHA256SUMS against the separate
// fingerprint before executing this script on the operator's machine.
import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {parseArgs} from 'node:util'

export const plans=['release','shop','live','public']
export const archiveName=plan=>'vessel-linux-x64'+(plan==='release'?'':'-'+plan)+'.tar.gz'
const env={PATH:process.env.PATH,LC_ALL:'C'}
export function fileHash(path){
  assert.ok(lstatSync(path).isFile(),path)
  const fd=openSync(path,'r')
  try{
    const hash=createHash('sha256'),chunk=Buffer.alloc(1024*1024)
    let size
    while((size=readSync(fd,chunk,0,chunk.length,null)))hash.update(chunk.subarray(0,size))
    return hash.digest('hex')
  }finally{closeSync(fd)}
}

export function inspect(folder){
  const files=['run-x64.mjs',...plans.map(archiveName)]
  const hashes=files.map(name=>fileHash(join(folder,name)))
  const lines=files.map((name,i)=>hashes[i]+'  '+name+'\n').join('')
  assert.equal(readFileSync(join(folder,'SHA256SUMS'),'utf8'),lines,'A handoff file changed')
  const rows=plans.map((plan,i)=>{
    const path=join(folder,files[i+1])
    const data=execFileSync('tar',['-xOzf',path,'vessel/manifest.json'],{env,maxBuffer:4<<20})
    const record=JSON.parse(data)
    assert.equal(record.target,'linux-x64')
    assert.equal(record.compare,plan==='release'?undefined:plan)
    assert.equal(Boolean(record.live),plan==='live')
    assert.deepEqual(Object.keys(record.builds).sort(),plan==='release'?['new','previous','stable']:['new','previous'])
    return {path,plan,record,archive:hashes[i+1],digest:createHash('sha256').update(data).digest('hex')}
  })
  const {version,builds}=rows[0].record
  assert.match(version,/^[0-9a-f]{40}$/)
  assert.notEqual(builds.previous.sdk,builds.new.sdk)
  for(const {record,plan} of rows){
    assert.equal(record.version,version)
    for(const [key,build] of Object.entries(record.builds)){
      const base=key==='previous'?builds.previous:builds.new
      for(const field of ['sdk','host','runtime','version','listener'])assert.deepEqual(build[field],base[field])
      if(key!=='previous'){
        assert.equal(build.verified.verified,true)
        assert.equal(build.verified.sha256,build.executable)
        assert.equal(build.verified.hostSha256,build.host)
        assert.equal(build.verified.prerenderDisabled,plan==='live')
        assert.equal(build.verified.prerendered,Number(plan==='public'))
      }
    }
  }
  const [, ,live,snapshots]=rows.map(row=>row.record.builds)
  assert.equal(live.previous.executable,snapshots.previous.executable)
  assert.equal(live.new.id,snapshots.new.id)
  assert.notEqual(live.new.executable,snapshots.new.executable)
  return rows
}

export function execute(rows,output,launch){
  mkdirSync(output,{mode:0o700})
  let failed=false
  for(const {plan,record,archive} of rows){
    const path=join(output,plan+'.json')
    console.log('Running',plan,record.version,archive)
    const status=launch(plan,path)
    assert.ok(status===0||status===1,'Runner aborted')
    const result=JSON.parse(readFileSync(path,'utf8'))
    assert.equal(result.host.commit,record.version)
    assert.equal(result.target,record.target)
    assert.equal(result.compare,record.compare)
    assert.equal(result.passed,status===0)
    assert.equal(result.nativeVerified,plan==='release'&&result.passed)
    failed ||= !result.passed
    console.log('Recorded',plan,fileHash(path),result.passed?'passed':'blocked')
  }
  const names=rows.map(({plan})=>plan+'.json')
  writeFileSync(join(output,'SHA256SUMS'),names.map(name=>fileHash(join(output,name))+'  '+name+'\n').join(''),{flag:'wx'})
  return Number(failed)
}

function run(rows,output){
  assert.equal(process.platform,'linux')
  assert.equal(process.arch,'x64')
  assert.equal(process.version,'v22.24.0')
  assert.notEqual(process.getuid(),0,'Use an ordinary account')
  execFileSync('openssl',['version'],{env})
  return execute(rows,output,(plan,destination)=>{
    const row=rows.find(item=>item.plan===plan)
    const work=mkdtempSync(join(tmpdir(),'vessel-x64-'))
    try{
      assert.equal(fileHash(row.path),row.archive,'Archive changed after inspection')
      execFileSync('tar',['-xzf',row.path,'-C',work],{env})
      const flag=plan==='release'?'--confirm-native-x64':'--rehearse'
      const child=spawnSync(process.execPath,['tests/production/portable.mjs',flag,'--output',destination],{
        cwd:join(work,'vessel'),env:{...env,HOME:work,TMPDIR:work},stdio:'inherit'
      })
      if(child.error)throw child.error
      assert.equal(child.signal,null)
      return child.status
    }finally{rmSync(work,{recursive:true,force:true})}
  })
}

if(import.meta.main){
  const {values:args}=parseArgs({options:{inspect:{type:'boolean'},'confirm-native-x64':{type:'boolean'},dir:{type:'string'}}})
  assert.ok((args.inspect&&!args['confirm-native-x64']&&!args.dir)||(!args.inspect&&args['confirm-native-x64']&&args.dir),
    'Use --inspect or --confirm-native-x64 --dir <new output directory>')
  const rows=inspect(import.meta.dirname)
  console.log('Verified',rows.length,'kits for',rows[0].record.version)
  if(args.inspect)console.log('Archive check only. No hardware result.')
  else process.exitCode=run(rows,resolve(args.dir))
}
