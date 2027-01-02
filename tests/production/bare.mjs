// Prove the runtime footprint, independently of PATH tricks. The application
// root filesystem has exactly seven files. The HTTP client lives in a
// different container and shares only this test's isolated network namespace.
import assert from 'node:assert/strict'
import { docker, hosts, image, rootfs } from './rootfs.mjs'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createShop } from '../../examples/shop-actions/create.mjs'
import { command, eventually, json, root } from '../support.mjs'
import { testSDK } from '../test-sdk.mjs'

async function client(){
  const origin='http://127.0.0.1:3000'
  const nav='application/vnd.vessel+json'
  let count=0
  async function send(path,status,init={}){
    count++
    const reply=await fetch(origin+path,{redirect:'manual',signal:AbortSignal.timeout(12000),...init})
    assert.equal(reply.status,status)
    assert.equal(reply.headers.get('x-bless-engine'),'standalone')
    return reply
  }
  const page=await send('/',200)
  assert.match(await page.text(),/New arrivals/)
  const jump=await send('/latest',307)
  assert.equal(new URL(jump.headers.get('location'),origin).pathname,'/notes')
  await jump.text()
  const anon=await send('/notes',200,{headers:{accept:nav}})
  assert.equal(anon.headers.get('x-bless-cache'),'prerender')
  assert.equal((await anon.json()).data.reader,'public-listener')
  const personal=await send('/notes',200,{headers:{accept:nav,cookie:'trial=t8'}})
  assert.notEqual(personal.headers.get('x-bless-cache'),'prerender')
  assert.equal((await personal.json()).data.reader,'private-member-8')
  const visitors=[]
  for(const slug of ['blue-hour','after-rain']){
    const available=await send('/saved',200,{headers:{accept:nav}})
    const cookie=available.headers.get('set-cookie').split(';')[0]
    assert.deepEqual((await available.json()).data.initial,[])
    assert.match(cookie,/^runout=[a-f0-9]{48}$/)
    const save=await send('/',303,{method:'POST',headers:{origin,cookie},body:new URLSearchParams({intent:'save',slug})})
    assert.equal(save.headers.has('set-cookie'),false)
    visitors.push([slug,cookie])
    await save.text()
  }
  assert.notEqual(visitors[0][1],visitors[1][1])
  for(const [slug,cookie] of visitors){
    const saved=await send('/saved',200,{headers:{accept:nav,cookie}})
    assert.deepEqual((await saved.json()).data.initial,[slug])
  }
  console.log('Verified',count,'HTTP requests from the separate client')
}

async function exercise(target){
  const dir=mkdtempSync(join(root,'.work/bare-'))
  const app=join(dir,'shop')
  let fs,container
  try{
    createShop(app,{sdk:'vessel-react'})
    mkdirSync(join(app,'app/notes'))
    copyFileSync(join(import.meta.dirname,'notes.tsx'),join(app,'app/notes/page.tsx'))
    writeFileSync(join(app,'vessel.config.json'),JSON.stringify({redirects:[{source:'/latest',destination:'/notes'}]}))
    const bin=testSDK(app,{target})
    const env={PATH:process.env.PATH,HOME:dir,VESSEL_RUNTIME_CACHE:join(dir,'cache'),npm_config_offline:'true'}
    command(app,['build','--standalone','--offline','--target',target],env,bin)
    const info=json(join(app,'.vessel/build/standalone.json'))
    assert.equal(info.hostSha256,hosts[target].sha256)
    const exe=join(app,'dist/shop')
    fs=rootfs(target,exe,info.sha256)
    const {imported,flags}=fs
    container=docker(['run','-d','--network=none',...flags,'--tmpfs=/state:rw,mode=1777,size=32m',
      '-e','BLESS_SHOP_DB=/state/shop.sqlite','-e','VESSEL_SHOP_DB=/state/shop.sqlite',
      '-e','VESSEL_ORIGIN=http://127.0.0.1:3000','--entrypoint=/shop',imported,'--host','127.0.0.1','--port','3000']).trim()
    assert.match(container,/^[a-f0-9]{64}$/)
    await eventually(()=>docker(['logs',container]).includes('READY 3000'),15000)
    const script="import assert from 'node:assert/strict'\nawait ("+client.toString()+")()"
    const result=docker(['run','--rm','--network=container:'+container,...flags,'-i',image,'node','--input-type=module','-'],script)
    docker(['stop','--timeout','8',container])
    assert.equal(docker(['inspect','--format','{{.State.ExitCode}}',container]).trim(),'0')
    console.log(target,info.sha256,'app plus six libraries, no Node, no npm, no project tree.',result.trim())
  }finally{
    try{
      if(/^[a-f0-9]{64}$/.test(container))docker(['rm','-f',container])
    }finally{
      fs?.close()
      rmSync(dir,{recursive:true,force:true})
    }
  }
}

for(const target of ['linux-arm64','linux-x64'])await exercise(target)
