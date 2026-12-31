import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {constants,copyFileSync,cpSync,mkdirSync,mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {docker,hosts,image,rootfs} from '../rootfs.mjs'
import {digest,json,eventually} from '../../support.mjs'
import {checkStarter} from '../../starter-browser.mjs'
import {launch} from '../../../standalone/tests/service.mjs'
import {automatic} from './automatic.mjs'
assert.ok(process.argv[2]&&['mac','arm64','x64'].includes(process.argv[3]),
  'Run from the prepared checkout with <kit> mac|arm64|x64')
const original=resolve(process.argv[2])
const dir=mkdtempSync(join(tmpdir(),'vessel-dry-'))
const kit=join(dir,'Kit with spaces'),project=join(dir,'First app')
const script=join(kit,'create.mjs')
const binary=join(dir,'isolated','first-app')
const release=json('.work/npm-release/receipt.json')
const env={PATH:process.env.PATH.split(':').filter(s=>!s.includes('node_modules')).join(':'),HOME:dir,TMPDIR:dir}
const run=(arg,stdio='inherit')=>execFileSync(process.execPath,[script,arg],{cwd:dir,env,stdio,encoding:'utf8',timeout:120000})
async function mac(){
  // Preserve the kit and check the copy from outside any checkout.
  run('--check')
  await automatic(script,dir,env)
  run('First app')
  assert.throws(()=>run('First app','pipe'),/Choose a new directory/)
  const dest=join(project,'dist/first-app')
  const spec=json(join(project,'.vessel/build/standalone.json'))
  assert.equal(spec.version,release.release.version)
  assert.equal(spec.hostSha256,hosts['darwin-arm64'].sha256)
  assert.equal(spec.sha256,digest(dest))
  assert.equal(spec.prerender.disabled,true)
  const bin=join(project,'node_modules/.bin/vessel')
  const check=JSON.parse(execFileSync(bin,['check','--standalone','--json'],{
    cwd:project,env,encoding:'utf8',timeout:60000
  }))
  assert.equal(check.state,'linked')
  assert.equal(check.version,spec.version)
  assert.ok(check.routes.some(r=>r.pattern==='/'))
  assert.deepEqual(check.issues,[])
  assert.deepEqual(json(join(project,'.vessel/build/standalone.json')),spec)
  assert.equal(digest(dest),spec.sha256)
  mkdirSync(join(dir,'isolated'))
  copyFileSync(dest,binary)
  assert.deepEqual(readdirSync(join(dir,'isolated')),['first-app'])
  const server=await launch(binary,{cwd:join(dir,'isolated')})
  try{
    const page=await server.get('/')
    assert.equal(page.status,200)
    assert.equal(page.headers.get('x-bless-engine'),'standalone')
    assert.match(await page.text(),/Add a star/)
    await checkStarter(server.url)
  }finally{await server.stop()}
  console.log('darwin-arm64',spec.version,spec.sha256,'standalone with empty PATH, verified in desktop and mobile browser')
  for(const [file,pattern] of [['installer.tgz',/Changed input/],['inputs.json',/kit inputs have changed/],
    ['packages/'+Buffer.from(json(join(kit,'inputs.json')).platforms['darwin-arm64'][0],'hex').toString('base64url')+'.tgz',/Changed starter dependency/]]){
    writeFileSync(join(kit,file),'damaged')
    assert.throws(()=>run('--check','pipe'),pattern)
    copyFileSync(join(original,file),join(kit,file))
  }
  run('--check')
  console.log('Rejected three corrupt copies and refused to replace an existing application')
}
async function linux(arch){
  assert.ok(['arm64','x64'].includes(arch))
  const key='linux-'+arch
  const platform=arch==='arm64'?'linux/arm64':'linux/amd64'
  const input=execFileSync('tar',['--format=ustar','-cf','-','.'],{cwd:kit,maxBuffer:180<<20,
    env:{PATH:process.env.PATH,COPYFILE_DISABLE:'1'}})
  const data=execFileSync('docker',['run','--platform',platform,'--rm','--pull=never','--network=none','--read-only',
    '--cap-drop=ALL','--security-opt=no-new-privileges','--user=65532:65532','--workdir=/tmp',
    '--tmpfs=/tmp:rw,exec,mode=1777,size=832m','-i',image,'sh','-ec',[
      'mkdir "My Kit" home','export HOME=/tmp/home TMPDIR=/tmp','tar -C "My Kit" -xf -',
      'node --version >&2','npm --version >&2','node "My Kit/create.mjs" --check >&2',
      'node "My Kit/create.mjs" --auto "First app" >&2',
      'cd "First app"','./node_modules/.bin/vessel check --standalone >&2',
      'tar -cf - dist/first-app .vessel/build/standalone.json'
    ].join('\n')],{timeout:240000,maxBuffer:96<<20,input,stdio:['pipe','pipe','inherit']})
  execFileSync('tar',['-xf','-'],{cwd:dir,input:data})
  const spec=json(join(dir,'.vessel/build/standalone.json'))
  assert.equal(spec.target,key)
  assert.equal(spec.version,release.release.version)
  assert.equal(spec.hostSha256,hosts[key].sha256)
  assert.equal(spec.prerender.disabled,true)
  const exe=join(dir,'dist/first-app')
  assert.equal(spec.sha256,digest(exe))
  const fs=rootfs(key,exe,spec.sha256)
  let container
  try{
    container=docker(['run','-d','--network=none',...fs.flags,'--entrypoint=/shop',fs.imported,
      '--host','127.0.0.1','--port','3000']).trim()
    assert.match(container,/^[a-f0-9]{64}$/)
    await eventually(()=>docker(['logs',container]).includes('READY 3000'),15000)
    const runClient=[
      "import assert from 'node:assert/strict'",
      "const page=await fetch('http://127.0.0.1:3000/')",
      "assert.equal(page.status,200)",
      "assert.equal(page.headers.get('x-bless-engine'),'standalone')",
      "const html=await page.text()",
      "assert.match(html,/Add a star/)",
      'const files=new Set(Array.from(html.matchAll(/(?:src|href)="(\\/_bless\\/[^"]+)"/g),m=>m[1]))',
      'assert.ok(files.size>0)',
      "for(const path of files){const res=await fetch(new URL(path,page.url)); assert.equal(res.status,200); assert.ok((await res.arrayBuffer()).byteLength)}",
      "console.log('Verified',files.size,'referenced assets')"
    ].join('\n')
    const result=docker(['run','--rm','--network=container:'+container,...fs.flags,'-i',image,
      'node','--input-type=module','-'],runClient)
    docker(['stop','--timeout','8',container])
    assert.equal(docker(['inspect','--format','{{.State.ExitCode}}',container]).trim(),'0')
    console.log(key,spec.sha256,'seven-file root, no Node or source, network disabled. '+result.trim())
  }finally{
    try{if(/^[a-f0-9]{64}$/.test(container))docker(['rm','-f',container])}finally{fs.close()}
  }
}
try{
  cpSync(original,kit,{recursive:true,mode:constants.COPYFILE_FICLONE})
  assert.equal(json(join(kit,'inputs.json')).commit,release.commit)
  assert.equal(release.commit,execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim())
  console.log('Rehearsing',digest(script),release.commit)
  if(process.argv[3]==='mac')await mac()
  else await linux(process.argv[3])
}finally{rmSync(dir,{recursive:true,force:true})}
