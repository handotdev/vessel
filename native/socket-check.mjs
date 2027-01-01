// A production supervisor owns a new 0700 run directory. Watch startup
// before the native exec so a temporary socket plus a rename cannot look
// like a direct bind. Some persistent volumes reject RENAME_NOREPLACE.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, watch, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const bin = resolve(process.argv[2])
const base = mkdtempSync('/tmp/vessel-bind-')
const run = '.vessel/run-direct'
const dir = join(base,run)
const socket = join(dir,'http.sock')
const mask = 0o027
try {
  assert.equal(process.platform,'linux')
  mkdirSync(dir,{recursive:true,mode:0o700})
  writeFileSync(join(dir,'routes.tsv'),'r0\tpage\t/\n')
  writeFileSync(join(dir,'active'),'candidate')
  const script = join(base,'check.mjs')
  writeFileSync(script,`
    import { writeFileSync } from 'node:fs'
    import { createServer } from 'node:http'
    const mask = process.umask()
    createServer((req,res)=>res.end('mask='+mask)).listen({fd:3},()=>{
      writeFileSync('${run}/ready','')
    })
  `)
  const events = []
  const handle = watch(dir,(type,name)=>events.push(name))
  const launch = `
    require('node:fs').writeFileSync('${run}/owner',String(process.pid))
    process.umask(${mask})
    const [bin,script]=process.argv.slice(1)
    process.execve(bin,[bin,'--supervise','0','127.0.0.1','${run}',process.execPath,script,'READY @port@'],process.env)
  `
  const child=spawn(process.execPath,['-e',launch,bin,script],{cwd:base,stdio:['ignore','pipe','pipe']})
  let logs=''
  child.stdout.on('data',chunk=>logs+=chunk)
  child.stderr.on('data',chunk=>logs+=chunk)
  const closed=once(child,'close')
  try {
    const start=performance.now()
    while(!/^READY \d+$/m.test(logs)) {
      if(child.exitCode!==null || child.signalCode || performance.now()-start>15000)
        throw Error('Supervisor failed to start. '+logs)
      await wait(10)
    }
    const port=Number(logs.match(/^READY (\d+)$/m)[1])
    const response=await fetch('http://127.0.0.1:'+port+'/',{signal:AbortSignal.timeout(5000)})
    assert.equal(response.status,200)
    assert.equal(await response.text(),'mask='+mask,'the renderer must inherit the original umask')
    const endpoint=lstatSync(socket)
    assert(endpoint.isSocket())
    assert.equal(endpoint.mode&0o777,0o600)
    assert(events.includes('http.sock'),JSON.stringify(events))
    assert.deepEqual([...new Set(events)].filter(name=>!['owner','active','http.sock','ready'].includes(name)),[],
      'No temporary socket or rename in the private run directory')
  } finally {
    handle.close()
    if(child.exitCode===null && !child.signalCode) child.kill('SIGTERM')
    const timer=setTimeout(()=>child.kill('SIGKILL'),6000).unref()
    const result=await closed
    clearTimeout(timer)
    if(/^READY \d+$/m.test(logs)) assert.deepEqual(result,[0,null],logs)
  }
  assert(!existsSync(dir))
  console.log('Verified private Linux bind, inherited mask and socket cleanup')
} finally {rmSync(base,{recursive:true,force:true})}
