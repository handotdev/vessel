// Validate the exact portable archive, including its integrity failure path.
// The Docker side gets tmpfs and stdin only, without access to host files.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { digest, root, text } from '../support.mjs'
import { certificate } from './proxy.mjs'

const {values:{target,archive,output,soak,diagnose}}=parseArgs({options:{
  target:{type:'string'},archive:{type:'string'},output:{type:'string'},soak:{type:'boolean'},diagnose:{type:'string'}
}})
if(diagnose!==undefined)assert.ok(!soak&&['blood','standalone'].includes(diagnose))
assert.ok(['linux-arm64','linux-x64'].includes(target))
assert.ok(archive&&output&&!existsSync(output),'Pass --archive, --target and a fresh --output file')
const sha=digest(archive)
assert.equal(text(archive+'.sha256'),sha+'  '+archive.split('/').at(-1)+'\n')
const image=text(join(root,'tools/npm/template/Dockerfile.vercel')).match(/^FROM (\S+) AS base$/m)[1]
const platform=target==='linux-arm64'?'linux/arm64':'linux/amd64'
const home=mkdtempSync(join(root,'.work/try-kit-'))
try{
  certificate(home)
  copyFileSync(archive,join(home,'kit.tgz'))
  const input=execFileSync('tar',['--format=ustar','-cf','-','kit.tgz','tls/key','tls/cert'],{
    cwd:home,maxBuffer:256<<20,env:{PATH:process.env.PATH,COPYFILE_DISABLE:'1'}
  })
  const commands=[
    'tar -xf -',
    'echo "'+sha+'  kit.tgz" | sha256sum -c - >&2',
    'tar -xzf kit.tgz',
    'cd vessel',
    'echo extra > unexpected.txt',
    'if node tests/production/portable.mjs --rehearse --output ../bad.json >../bad.log 2>&1; then exit 1; fi',
    'grep -q "unexpected.txt" ../bad.log || { cat ../bad.log >&2; exit 1; }',
    'mv unexpected.txt ..',
    'cp README.md ../guide && echo tampered >> README.md',
    'if node tests/production/portable.mjs --rehearse --output ../bad.json >../bad.log 2>&1; then exit 1; fi',
    'grep -q "README.md" ../bad.log || { cat ../bad.log >&2; exit 1; }',
    'mv ../guide README.md',
    'rc=0',
    'node tests/production/portable.mjs --rehearse '+(soak?'--soak ':'')+(diagnose?'--diagnose '+diagnose+' ':'')+
      '--test-tls /tmp/tls --output ../result.json >&2 || rc=$?',
    'if [ -s ../result.json ]; then cat ../result.json; fi',
    'exit "$rc"'
  ]
  const run=spawnSync('docker',['run','--platform',platform,'--pull=never','--network=none','--rm',
    '--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--user=65532:65532',
    '--tmpfs=/tmp:rw,exec,mode=1777,size=768m','--workdir=/tmp','-i',image,'sh','-ec',commands.join('\n')],
    {input,encoding:'utf8',stdio:['pipe','pipe','inherit'],maxBuffer:16<<20})
  if(run.error)throw run.error
  assert.ok(run.stdout,'No portable receipt. Container exit '+(run.signal??run.status))
  const result=JSON.parse(run.stdout)
  assert.equal(result.target,target)
  assert.equal(result.full,Boolean(soak))
  assert.equal(result.nativeVerified,false)
  if(diagnose){
    assert.equal(result.diagnostic,diagnose)
    assert.deepEqual(result.probes.map(row=>row.config.mode),['profile','control'])
    assert.equal(result.qualifies,false)
    assert.equal(result.measurements,undefined)
  }else if(result.compare){
    assert.deepEqual(result.measurements.map(row=>row.config.engine),
      result.compare==='live'?['standalone']:['blood','standalone'])
    assert.equal(result.full,false)
  }else{
    assert.equal(result.upgrade.length,2)
    assert.equal(result.races.length,4)
    assert.equal(result.soaks.length,2)
  }
  writeFileSync(output,JSON.stringify({...result,archive:sha,image,exit:run.status,
    extraFileRejected:true,changedFileRejected:true},null,2)+'\n',{flag:'wx'})
  assert.equal(run.status,result.passed?0:1)
  if(!result.passed){
    console.error('Release blocked. Review the complete result in',output)
    process.exitCode=1
  }else console.log('Validated the private archive',target,sha,result.verifiedFiles,'files. No native certification.')
} finally {rmSync(home,{recursive:true,force:true})}
