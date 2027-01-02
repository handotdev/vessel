// Two actual Linux executables behind nginx. No published ports, bind
// mounts or external connections. The client alone has the test CA.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { digest, eventually, root, text } from '../support.mjs'
import { prepare } from './lab.mjs'
import { docker, image, rootfs } from './rootfs.mjs'

const nginx='nginx:1.30.9-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce'
const origin='https://vessel.test:8443'

function files(lab){
  const target=join(lab.home,'test'),client=join(lab.home,'client')
  mkdirSync(target,{mode:0o700})
  mkdirSync(client,{mode:0o700})
  writeFileSync(join(target,'openssl.cnf'),'[req]\nprompt=no\ndistinguished_name=name\nx509_extensions=ext\n[name]\nCN=vessel.test\n[ext]\nsubjectAltName=DNS:vessel.test\n')
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-config','openssl.cnf',
    '-keyout','tls.key','-out','tls.crt'],{cwd:target,stdio:'pipe'})
  const config=text(join(root,'tools/proxy/nginx.conf')).replace('user nginx;','')
    .replace('access_log off;',`log_format counts '$connection $request_method $status $upstream_addr $upstream_status';
    access_log /tmp/counts.log counts;
    upstream candidate { server release-b:3000; keepalive 16; }`)
    .replace('server 127.0.0.1:3000;','server release-a:3000;')
    .replace('server_name 127.0.0.1;',`server_name vessel.test;
        if ($host != vessel.test) { return 421; }
        location ^~ /_bless/ {
            root /tmp/test;
            types { application/javascript js; application/json json; text/css css; }
            add_header Cache-Control "public, max-age=31536000, immutable";
        }`)
    .replace('proxy_pass http://runout;',`proxy_next_upstream off;
            set $pool runout;
            if (-f /tmp/candidate) { set $pool candidate; }
            proxy_pass http://$pool;`)
  writeFileSync(join(target,'nginx.conf'),config)
  copyFileSync(join(target,'tls.crt'),join(client,'tls.crt'))
  for(const file of ['nginx-client.mjs','store.mjs'])copyFileSync(join(import.meta.dirname,file),join(client,file))
  const assets={}
  for(const [path,{bytes}] of lab.assets){
    assert.match(path,/^\/_bless\/[a-zA-Z0-9_./-]+$/)
    assert.ok(!path.split('/').includes('..'))
    const file=join(target,path)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,bytes,{flag:'wx'})
    assets[path]=digest(file)
  }
  assert.ok(Object.keys(assets).some(p=>p.endsWith('.js')))
  const builds=Object.fromEntries(Object.entries(lab.builds).map(([k,b])=>[k,b.embeddedId]))
  writeFileSync(join(client,'inputs.json'),JSON.stringify({builds,assets}))
  return Object.keys(assets).length
}

// Check every upstream independently of the client's results. A second
// upstream on a failed POST would appear as another address and status.
export function reconcile(requests,log,addresses,assets,phase){
  assert.ok(['before','after'].includes(phase))
  assert.ok(Number.isSafeInteger(assets)&&assets>0)
  assert.notEqual(addresses.A,addresses.B)
  const expected=[]
  const post=(server,status)=>expected.push(['POST',status,server])
  const view=server=>{
    // Health, three pairs of notes pages and two accounts, then all assets.
    for(let n=0;n<9;n++)expected.push(['GET',200,server])
    for(let n=0;n<assets;n++)expected.push(['GET',200,'-'])
  }
  expected.push(['GET',421,'-'])
  view('A')
  expected.push(['GET',200,'A']) // The original HTML form
  view('B')
  post('B',401)
  post('B',409)
  post('B',303)
  view('B')
  post('B',502)
  view('A')
  if(phase==='before')post('A',303)
  post('A',200)
  post('A',422)
  view('A')
  assert.deepEqual(requests,expected)
  const lines=log.trim().split('\n')
  const connection=lines[0].split(' ')[0]
  assert.match(connection,/^[0-9]+$/)
  assert.deepEqual(lines,expected.map(([method,status,server])=>{
    const via=server==='-'?'- -':addresses[server]+':3000 '+status
    return [connection,method,status,via].join(' ')
  }))
  const count=key=>requests.filter(row=>row[2]===key).length
  const posts=requests.filter(([method])=>method==='POST').map(([,code,server])=>[server,code])
  return {phase,requests:requests.length,visits:{A:count('A'),B:count('B')},
    assets:count('-')-1,wrongHost:1,posts,forwardedPosts:posts.length}
}

function checkLogs(id){
  const {status,stdout,stderr}=spawnSync('docker',['logs',id],{encoding:'utf8',timeout:10000})
  assert.equal(status,0)
  assert.ok(!/trial=t[01]|private-member-|expectedOwner|revision-0|alternate-0|TRIAL_DB|INSERT INTO/.test(stdout+stderr),
    'Private form or session data in the logs')
}

async function run(images,lab,assets,phase){
  const containers=[],apps={}
  const start=args=>{
    const id=docker(['run','-d',...common,...args]).trim()
    assert.match(id,/^[a-f0-9]{64}$/)
    containers.unshift(id)
    return id
  }
  const load=(id,folder,after='true')=>{
    const archive=execFileSync('tar',['--format=ustar','-cf','-',folder],{
      cwd:lab.home,maxBuffer:16<<20,env:{PATH:process.env.PATH,COPYFILE_DISABLE:'1'}})
    docker(['exec','-i',id,'sh','-ec','cd /tmp && tar -xf - && '+after],archive)
  }
  const network=docker(['network','create','--internal','--driver','bridge','vessel-'+randomUUID()]).trim()
  assert.match(network,/^[a-f0-9]{64}$/)
  const common=['--network',network,'--pids-limit','128',...images[0].flags]
  const temp='--tmpfs=/tmp:rw,nosuid,nodev,noexec,mode=1777,size=32m'
  try{
    const client=start(['--ipc=shareable',temp,'--entrypoint=sleep',image,'300'])
    load(client,'client')
    const test=['-w','/tmp/client',client,'node','--disable-warning=ExperimentalWarning','nginx-client.mjs']
    const env=JSON.parse(docker(['exec',...test,'seed']))
    const addresses={}
    for(const [index,key] of ['A','B'].entries()){
      const settings={...env,TRIAL_INSTANCE:key+'-standalone',VESSEL_ORIGIN:origin,NODE_ENV:'production'}
      const id=start(['--network-alias','release-'+key.toLowerCase(),'--ipc=container:'+client,
        ...Object.entries(settings).flatMap(([k,v])=>['-e',k+'='+v]),'--entrypoint=/shop',
        images[index].imported,'--host','0.0.0.0','--port','3000','--workers','1'])
      apps[key]=id
      addresses[key]=docker(['inspect','--format','{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',id]).trim()
      assert.match(addresses[key],/^\d+\.\d+\.\d+\.\d+$/)
      await eventually(()=>docker(['logs',id]).includes('READY 3000'),15000)
    }
    const front=start(['--network-alias=vessel.test',temp,
      '--tmpfs=/var/cache/nginx:rw,nosuid,nodev,noexec,mode=1777,size=16m','--entrypoint=/bin/sh',nginx,
      '-ec','while [ ! -f /tmp/ready ]; do sleep 0.1; done; exec nginx -c /tmp/test/nginx.conf -g "daemon off;"'])
    load(front,'test','nginx -t -c /tmp/test/nginx.conf && touch ready')
    await eventually(()=>docker(['exec',front,'test','-s','/tmp/nginx.pid'])!==undefined,10000)
    const child=spawn('docker',['exec','-i',...test,'walk',phase],{stdio:['pipe','pipe','inherit'],timeout:90000})
    const closed=once(child,'close')
    child.stdin.on('error',()=>{})
    const lines=createInterface({input:child.stdout})
    const swaps=['B','A']
    let report
    try{
      for await(const line of lines){
        if(swaps.length){
          assert.equal(line,swaps.shift())
          if(line==='A'){
            docker(['kill',apps.B])
            assert.equal(docker(['wait',apps.B]).trim(),'137')
          }
          const file=line==='B'?['touch','/tmp/candidate']:['unlink','/tmp/candidate']
          docker(['exec',front,...file])
          child.stdin.write(line+'\n')
        }else{
          assert.equal(report,undefined)
          report=JSON.parse(line)
        }
      }
      assert.deepEqual(await closed,[0,null])
    }finally{
      child.stdin.end()
      if(child.exitCode===null&&child.signalCode===null)child.kill()
      await closed
    }
    assert.equal(swaps.length,0)
    const {requests,executions,attempts,changes}=report
    const result=reconcile(requests,docker(['exec',front,'cat','/tmp/counts.log']),addresses,assets,phase)
    assert.equal(executions,result.forwardedPosts)
    assert.equal(attempts,executions-2)
    assert.equal(changes,2)
    docker(['stop','--timeout','8',apps.A])
    assert.equal(docker(['wait',apps.A]).trim(),'0')
    for(const id of [apps.A,apps.B,front])checkLogs(id)
    return {...result,executions,attempts,changes}
  }finally{
    try{
      if(containers.length)docker(['rm','--force',...containers])
    }finally{docker(['network','rm',network])}
  }
}

async function drill(lab){
  const target=lab.report.target,assets=files(lab),images=[]
  try{
    for(const key of ['A','B'])images.push(rootfs(target,lab.builds[key].exe,lab.report.builds[key].executable))
    const trials=[]
    for(const phase of ['before','after'])trials.push(await run(images,lab,assets,phase))
    return {target,nginx,client:image,assetsPerVisit:assets,builds:lab.report.builds,trials}
  }finally{
    try{images[1]?.close()}finally{images[0]?.close()}
  }
}

if(import.meta.main){
  const {values:{from,output,target='linux-'+process.arch}}=parseArgs({options:{
    from:{type:'string'},output:{type:'string'},target:{type:'string'}
  }})
  assert.ok(from,'Use --from <previous SDK archive> [--target linux-arm64|linux-x64] [--output <private file>]')
  assert.ok(['linux-arm64','linux-x64'].includes(target))
  const lab=prepare({from:resolve(from),publicPage:true,variant:false,noPrerender:true,artifactTarget:target})
  try{
    const report=await drill(lab)
    if(output)writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600})
    for(const trial of report.trials)console.log('Stopped the standalone server',trial.phase,'commit.',
      trial.requests,'requests and',trial.forwardedPosts,'forms on one nginx HTTP/2 connection. Two changes verified after rollback.')
  }finally{lab.cleanup()}
}
