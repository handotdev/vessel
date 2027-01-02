// A real browser on the host talks to the same HTTPS proxy as the normal
// demo. A and B share only a network-disabled Linux loopback namespace and
// disposable SQLite storage. No host directories, ports or Docker socket
// are mounted into the containers. The scratch image has no Node binary.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { eventually } from '../support.mjs'
import { docker, image, rootfs } from './rootfs.mjs'

// Forward bytes over a separate docker exec pipe for each HTTP/1.1
// connection. The browser-facing connection stays on TLS and HTTP/2.
// There is no replay logic and no exposed container port.
async function forward(id,port){
  assert.ok(port>0&&port<=65535)
  const script=`
    const socket=require('node:net').connect(${port},'127.0.0.1')
    process.stdin.pipe(socket).pipe(process.stdout)
    socket.on('close',()=>process.stdin.destroy())
    socket.on('error',()=>process.exit(1))
  `
  const pipes=new Map()
  const listener=createServer(client=>{
    const child=spawn('docker',['exec','-i',id,'node','-e',script],{stdio:['pipe','pipe','inherit']})
    pipes.set(client,child)
    const done=()=>{pipes.delete(client);client.destroy()}
    child.on('error',done)
    child.on('close',done)
    child.stdin.on('error',()=>client.destroy())
    client.on('error',()=>child.stdin.destroy())
    client.on('close',()=>child.stdin.end())
    client.pipe(child.stdin)
    child.stdout.pipe(client)
  })
  listener.listen(0,'127.0.0.1')
  await once(listener,'listening')
  const url='http://127.0.0.1:'+listener.address().port
  return {url,async close(){
    const closed=new Promise(done=>listener.close(done))
    for(const socket of pipes.keys())socket.destroy()
    await closed
    await eventually(()=>!pipes.size)
  }}
}

const initialize=`
  import { storage } from './store.mjs'
  import { writeFileSync } from 'node:fs'
  const {db,gate,markers,shop,ledger,env}=storage('/dev/shm')
  for(const connection of [db,gate,markers])connection.close()
  writeFileSync('files.json',JSON.stringify({shop,ledger}))
  console.log(JSON.stringify(env))
`
const observe=`
  import { observeStore } from './store.mjs'
  import { readFileSync } from 'node:fs'
  import { DatabaseSync } from 'node:sqlite'
  const {shop,ledger}=JSON.parse(readFileSync('files.json'))
  const db=new DatabaseSync(ledger)
  try{console.log(JSON.stringify(observeStore({db,shop},process.argv[1])))}finally{db.close()}
`

// The control database lives in the private Linux namespace too. Hold a
// separate lock across the save. The durable marker comes from B *after*
// commit. Keep stdin open until B has exited, even if the UI is slow.
const watch=`
  import { DatabaseSync } from 'node:sqlite'
  const gate=new DatabaseSync(process.argv[1])
  const markers=new DatabaseSync(process.argv[2])
  const read=markers.prepare("SELECT phase FROM reached WHERE operation='first'")
  gate.exec('BEGIN IMMEDIATE')
  console.log('armed')
  const poll=setInterval(()=>{
    if(read.get()?.phase!=='after')return
    clearInterval(poll)
    console.log('committed')
  },5)
  const deadline=setTimeout(()=>process.exit(2),18000)
  process.stdin.once('end',()=>{
    clearInterval(poll)
    clearTimeout(deadline)
    gate.exec('ROLLBACK')
    gate.close()
    markers.close()
  })
  process.stdin.resume()
`

async function hold(id,env){
  const child=spawn('docker',['exec','-i',id,'node','--disable-warning=ExperimentalWarning',
    '--input-type=module','-e',watch,env.TRIAL_GATE,env.TRIAL_MARKERS])
  const finished=once(child,'close')
  let status='',log=''
  child.stdin.on('error',e=>{log+=e.message})
  child.stdout.on('data',data=>{status+=data})
  child.stderr.on('data',data=>{log+=data})
  const until=async mark=>{
    await eventually(()=>child.exitCode!==null||status.includes(mark),7000)
    assert.equal(child.exitCode,null,log)
    assert.ok(status.includes(mark))
  }
  const release=async()=>{
    child.stdin.end()
    const [code]=await finished
    assert.equal(code,0,log)
  }
  try{
    await until('armed')
    return {wait:()=>until('committed'),release}
  }catch(error){await release();throw error}
}

export function isolated(lab){
  const fs=rootfs(lab.report.target,lab.builds.B.exe,lab.report.builds.B.executable)
  const {flags,imported}=fs
  const temp=['--tmpfs=/tmp:exec,rw,mode=1777,size=160m','--workdir=/tmp']
  let regular
  try{
    regular=execFileSync('tar',['--format=ustar','-cf','-','package.json','node_modules','.vessel/build'],{
      cwd:lab.builds.A.app,env:{PATH:process.env.PATH,COPYFILE_DISABLE:'1'},maxBuffer:96<<20
    })
  }catch(error){fs.close();throw error}

  function create(){
    // Keep the namespace and RAM disk alive across server loss and restarts.
    const id=docker(['run','--rm','--init','-di','--network=none','--ipc=shareable',...flags,...temp,
      image,'node','-e','process.stdin.resume()']).trim()
    assert.match(id,/^[a-f0-9]{64}$/)
    const run=(code,...args)=>JSON.parse(docker(['exec',id,'node','--disable-warning=ExperimentalWarning',
      '--input-type=module','-e',code,...args]))
    let closed=false
    function close(){
      if(!closed)docker(['stop','--timeout','4',id])
      closed=true
    }
    let env
    try{
      docker(['exec','-i',id,'sh','-ec','cat > store.mjs'],readFileSync(new URL('./store.mjs',import.meta.url)))
      env=run(initialize)
    }catch(error){close();throw error}

    async function replica(build,engine,store,origin,{workers}){
      const v8=engine==='standalone'
      assert.equal(build.name,v8?'B':'A')
      const instance=build.name+'-'+engine
      const container='vessel-demo-'+randomUUID()
      const entries={...env,TRIAL_INSTANCE:instance,VESSEL_ORIGIN:origin,NODE_ENV:'production'}
      const settings=Object.entries(entries).flatMap(([k,v])=>['-e',k+'='+v])
      const program=v8?['--entrypoint=/shop',imported,'--host','127.0.0.1','--port','0','--workers',String(workers)]:
        [...temp,'-i',image,'sh','-ec','tar -xf -; exec node node_modules/vessel-react/bin/vessel.mjs start --engine blood --port 0']
      const child=spawn('docker',['run','--rm','--name',container,'--network=container:'+id,
        '--ipc=container:'+id,...flags,...settings,...program],{stdio:['pipe','pipe','pipe']})
      let log='',exited=false,bridge,closing
      const keep=bytes=>{log=(log+bytes).slice(-4096)}
      for(const stream of [child.stdout,child.stderr])stream.on('data',keep)
      child.stdin.on('error',keep)
      child.stdin.end(v8?undefined:regular)
      const exit=once(child,'close').then(([code])=>{exited=true;return code})
      async function finish(abrupt){
        try{
          if(!exited)docker(abrupt?['kill',container]:['stop','--timeout','8',container])
          assert.equal(await exit,abrupt?137:0,log)
        }finally{await bridge?.close()}
      }
      const close=()=>closing??=finish(false)
      const kill=()=>closing??=finish(true)
      const pattern=v8?/^READY (\d+)\r?$/m:/http:\/\/127\.0\.0\.1:(\d+)/
      try{
        await eventually(()=>exited||pattern.test(log),15000)
        assert.ok(!exited,log)
        const port=Number(log.match(pattern)[1])
        bridge=await forward(id,port)
        const r=await fetch(bridge.url+'/health',{signal:AbortSignal.timeout(7000)})
        assert.equal(r.status,200)
        assert.equal(r.headers.get('x-bless-engine'),engine)
        assert.deepEqual(await r.json(),{instance,member:null})
        return {url:bridge.url,engine,instance,close,kill}
      }catch(error){
        if(!exited)await close()
        throw error
      }
    }
    return {store:{close},connections:4,inspect:key=>run(observe,key),replica,hold:()=>hold(id,env)}
  }
  return {create,close:fs.close}
}
