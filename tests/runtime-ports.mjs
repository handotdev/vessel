// A runtime choice must not change which port npm start claims. Hold the
// default and an explicit port throughout startup. Never contact either.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { command, root, json } from './support.mjs'
import { testSDK } from './test-sdk.mjs'
import { launch } from '../standalone/tests/service.mjs'

const home=mkdtempSync(join(root,'.work/port-test-'))
const app=join(home,'radio')
const env={PATH:process.env.PATH,HOME:home,CI:'true',VESSEL_RUNTIME_CACHE:join(home,'cache'),npm_config_offline:'true'}
const held=[]
async function occupy(port) {
  const server=createServer(socket=>socket.destroy())
  try {
    server.listen(port,'127.0.0.1')
    await once(server,'listening')
    held.push(server)
    return server.address().port
  } catch (error) {
    if (port && error.code==='EADDRINUSE') return port
    throw error
  }
}

try {
  const bin=testSDK(app)
  const fixed=await occupy(0)
  await occupy(3000)
  await occupy(3001)
  mkdirSync(join(app,'app'))
  copyFileSync(join(root,'tests/fixture/tsconfig.json'),join(app,'tsconfig.json'))
  writeFileSync(join(app,'app/page.tsx'),`
    export function load(){return {name:"Vessel <vinyl>",secret:"NEVER_RENDER_ME"}}
    export default function Page({data}:{data:{name:string}}){
      return <main><h1 title={data.name}>Listen to {data.name}</h1></main>
    }`)
  command(app,['build','--runtime','standalone','--offline'],env,bin)
  const exe=join(app,json(join(app,'.vessel/build/standalone.json')).output)
  const busy=String(fixed)
  for(const [file,args] of [[process.execPath,[bin,'start']],[exe,[]]]){
    for(const [flags,vars] of [[['--port',busy],{}],[[],{PORT:busy}]]){
      const result=spawnSync(file,[...args,...flags],{cwd:app,env:{...env,...vars},timeout:8000,encoding:'utf8'})
      assert.equal(result.status,1,result.stderr)
      assert.match(result.stderr,/could not serve/)
      assert.doesNotMatch(result.stdout,/READY/)
    }
  }
  // --port has precedence over PORT. The default is the only case where
  // a busy port number may advance automatically.
  for (const automatic of [false,true]) {
    const server=await launch(process.execPath,{cwd:app,
      env:automatic?env:{...env,PORT:busy},args:automatic?[bin,'start']:[bin,'start','--port','0']})
    try {
      if (automatic) assert.ok(server.port>3001,server.logs())
      assert.notEqual(server.port,fixed)
      const response=await server.get('/')
      assert.equal(response.status,200)
      assert.equal(response.headers.get('x-bless-engine'),'standalone')
      const html=await response.text()
      assert.ok(html.includes('<main><h1 title="Vessel &lt;vinyl&gt;">Listen to <!-- -->Vessel &lt;vinyl&gt;</h1></main>'),html)
      assert.doesNotMatch(html,/NEVER_RENDER_ME|<script/)
      console.log(automatic?'next free port':'OS-assigned port',server.port)
    } finally {await server.stop()}
  }
} finally {
  for(const server of held)server.close()
  rmSync(home,{recursive:true,force:true})
}
