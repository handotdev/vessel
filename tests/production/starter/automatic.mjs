// Use real npm commands against a generated project, with no registry or DB.
// PostgreSQL connectivity and writes have their own test in postgres.mjs.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {existsSync,mkdirSync,readFileSync,symlinkSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {digest,json,root} from '../../support.mjs'

async function start(cwd,env,engine,pattern) {
  // npm can spawn a shell as well as the server. Keep just this test's
  // children in a private process group and always stop the whole group.
  const proc=spawn('npm',['start','--','--port','0','--host','127.0.0.1'],{
    env,cwd,detached:true,stdio:['ignore','pipe','pipe']
  })
  let output='',done=false
  const closed=once(proc,'close').then(()=>{done=true})
  const record=chunk=>{output=(output+chunk).slice(-16000)}
  proc.stdout.on('data',record)
  proc.stderr.on('data',record)
  const signal=name=>{
    if(!done&&proc.pid)try{process.kill(-proc.pid,name)}catch(e){if(e.code!=='ESRCH')throw e}
  }
  try{
    const limit=performance.now()+15000
    const ready=engine==='standalone'?/^READY (\d+)\r?$/m:/http:\/\/127\.0\.0\.1:(\d+)/
    while(!ready.test(output)){
      assert(!done&&performance.now()<limit,output||'No readiness signal')
      await wait(10)
    }
    const port=Number(output.match(ready)[1])
    assert(port>0&&port<65536)
    const page=await fetch('http://127.0.0.1:'+port+'/',{redirect:'manual',signal:AbortSignal.timeout(5000)})
    assert.equal(page.status,200,output)
    assert.equal(page.headers.get('x-bless-engine'),engine)
    assert.match(await page.text(),pattern)
  }finally{
    signal('SIGTERM')
    const hard=setTimeout(()=>signal('SIGKILL'),8000).unref()
    try{await closed}finally{clearTimeout(hard)}
  }
}

export async function automatic(script,dir,base){
  const cwd=join(dir,'Automatic starter')
  const env={...base,CI:'true',npm_config_offline:'true',npm_config_update_notifier:'false',
    npm_config_cache:join(dir,'npm-offline'),VESSEL_RUNTIME_CACHE:join(dir,'runtime')}
  const run=(bin,args,folder=cwd)=>execFileSync(bin,args,{
    cwd:folder,env,encoding:'utf8',timeout:120000,stdio:['ignore','pipe','pipe']
  })
  for(const args of [['--auto'],['--auto','--check'],['--check','--auto']]){
    assert.throws(()=>run(process.execPath,[script,...args],dir),/Run node create\.mjs/)
  }
  run(process.execPath,[script,'--auto',cwd],dir)
  assert.throws(()=>run(process.execPath,[script,'--auto',cwd],dir),/Choose a new directory/)
  const app=json(join(cwd,'package.json'))
  assert.equal(app.scripts.build,'vessel build')
  assert.equal(app.scripts.start,'vessel start')
  const config=join(cwd,'vessel.config.json')
  assert.deepEqual(json(config),{runtime:'auto'})
  const page=join(cwd,'app/page.tsx')
  const source=readFileSync(page)
  const exe=join(cwd,'dist',app.name)
  const sha=digest(exe)
  const manifest=()=>json(join(cwd,'.vessel/build/manifest.json'))
  const inspect=()=>JSON.parse(run(join(cwd,'node_modules/.bin/vessel'),['check','--json']))
  const choice={policy:'auto',selected:'standalone',reasons:[]}
  assert.deepEqual(inspect().runtime,choice)
  assert.deepEqual(manifest().runtime,choice)
  await start(cwd,env,'standalone',/Add a star/)

  for(const name of ['pg','@types/pg']){
    const path=join(cwd,'node_modules',name)
    const input=join(root,'tests/production/postgres/node_modules',name)
    assert.ok(existsSync(join(input,'package.json')),'Install the pinned PostgreSQL fixture first')
    mkdirSync(dirname(path),{recursive:true})
    symlinkSync(input,path)
  }
  writeFileSync(page,`import {Pool} from "pg"
    import type {PageProps} from "vessel-react"
    export function load(){return {driver:typeof Pool==="function"?"Pool available":"missing"}}
    export default function Page({data}:PageProps<typeof load>){return <h1>{data.driver}</h1>}`)
  const next=inspect()
  assert.equal(next.applyCommand,'npm run build')
  assert.equal(next.runtime.selected,'node')
  assert(next.runtime.reasons.some(r=>r.chain?.at(-1)==='pg'))
  run('npm',['run','build'])
  assert.deepEqual(manifest().runtime,next.runtime)
  await start(cwd,env,'blood',/Pool available/)

  // Having pg installed should not affect an app that no longer imports it.
  writeFileSync(page,source)
  run('npm',['run','build'])
  assert.deepEqual(manifest().runtime,choice)
  assert.equal(digest(exe),sha)
  await start(cwd,env,'standalone',/Add a star/)
  console.log('npm run build and npm start selected standalone, Blood + Node with pg, then the identical executable')
}
