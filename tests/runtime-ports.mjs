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
  const defects=[]
  function expectStartup(ok,message){
    if(!ok)defects.push(message)
  }
  for(const [file,args] of [[process.execPath,[bin,'start']],[exe,[]]]){
    const mode=file===exe?'executable':'npm start'
    for(const [flags,vars] of [[['--port',busy],{}],[[],{PORT:busy}]]){
      const result=spawnSync(file,[...args,...flags],{cwd:app,env:{...env,...vars},timeout:8000,encoding:'utf8'})
      assert.equal(result.status,1,result.stderr)
      assert.match(result.stderr,/could not serve/)
      assert.doesNotMatch(result.stdout,/READY/)
      const context=mode+' '+(flags.length?'--port':'PORT')
      expectStartup(!/https?:\/\//.test(result.stdout+result.stderr),context+' advertised a listener it did not open')
      expectStartup(result.stderr.includes('Port '+busy+' is in use')&&result.stderr.includes('--port 0'),
        context+' did not explain how to choose a different port')
    }
  }
  // --port has precedence over PORT. The default is the only case where
  // a busy port number may advance automatically. The printed URL must
  // come from the bound socket, even when the OS assigns a port.
  for(const [file,args] of [[process.execPath,[bin,'start']],[exe,[]]]){
    const mode=file===exe?'executable':'npm start'
    const cases=[
      ['--port 0',['--port','0'],{PORT:busy}],
      ['PORT=0',[],{PORT:'0'}],
      ['auto',file===exe?['--port','auto']:[],{}]
    ]
    for(const [label,flags,vars] of cases){
      const server=await launch(file,{cwd:app,env:{...env,...vars},args:[...args,...flags]})
      try{
        if(label==='auto')assert.ok(server.port>3001,server.logs())
        assert.notEqual(server.port,fixed)
        const response=await server.get('/')
        assert.equal(response.status,200)
        assert.equal(response.headers.get('x-bless-engine'),'standalone')
        const html=await response.text()
        assert.ok(html.includes('<main><h1 title="Vessel &lt;vinyl&gt;">Listen to <!-- -->Vessel &lt;vinyl&gt;</h1></main>'),html)
        assert.doesNotMatch(html,/NEVER_RENDER_ME|<script/)
        const log=server.logs().replaceAll('\r','')
        const start=log.indexOf('READY '+server.port+'\n')
        expectStartup(start>=0&&log.indexOf(server.url)>start&&log.match(/http:\/\/\S+/g)?.length===1,
          mode+' '+label+' did not print exactly one usable URL after readiness')
        console.log(mode,label,server.port)
      }finally{await server.stop()}
    }
  }
  assert.deepEqual(defects,[])
} finally {
  for(const server of held)server.close()
  rmSync(home,{recursive:true,force:true})
}
