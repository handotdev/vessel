// Interactive and non-interactive modes use the same browser actions,
// crash latch, HTTP/2 proxy and independent database checks.
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { testBrowser } from '../release-browser.mjs'
import { exercise } from './browser.mjs'
import { prepare, target } from './lab.mjs'
import { pinLiveInputs } from './live-series.mjs'
import { assignSlots, matchLiveBuilds } from './live-slots.mjs'
import { certificate } from './proxy.mjs'
import { verifyWalkthrough, walkthrough } from './walkthrough.mjs'

const {values}=parseArgs({options:{verify:{type:'boolean'},from:{type:'string'},isolated:{type:'boolean'},
  comparison:{type:'string'},checkout:{type:'string'},fingerprint:{type:'string'},
  output:{type:'string'},record:{type:'string'},'lose-reply':{type:'boolean'}}})
if(values.output)assert.ok(!existsSync(values.output),'Choose a new demo output file')
if(values.record)assert.ok(values.record.endsWith('.html')&&!existsSync(values.record)&&values.record!==values.output,
  'Choose a new .html file for the local walkthrough')
if(values.isolated)values.artifactTarget='linux-'+process.arch
const interactive=!values.verify && process.stdin.isTTY===true
console.log('Building two packed copies of the record shop. All data stays on this computer.')
let pins
if(values.comparison!==undefined){
  const fingerprint=values.fingerprint??process.env.RECEIPT_DIGEST
  assert.ok(values.from&&values.comparison&&fingerprint,
    'To replay a measured pair, pass --from, --comparison and --fingerprint <release receipt SHA-256>')
  pins=await pinLiveInputs(values.from,values.comparison,
    values.checkout===undefined?undefined:resolve(values.checkout),fingerprint)
  assert.equal(pins.measured.target,values.artifactTarget??target,'Use the measured platform')
  console.log('Rebuilding the measured live executable',pins.slots.B.executable)
  if(pins.common.comparisonBlocks.length)console.log('Open performance findings',pins.common.comparisonBlocks)
}else{
  assert.ok(values.checkout===undefined&&values.fingerprint===undefined,
    'Use --comparison when selecting a measured release')
}
const lab=prepare(pins?{from:values.from,candidate:pins.candidate,artifactTarget:values.artifactTarget,
  variant:false,publicPage:true,noPrerender:true}:values)
let browser,terminal,containers
try{
  if(pins){
    matchLiveBuilds(pins.measured,lab.report)
    lab.builds=assignSlots(lab.builds,pins.slots)
    lab.report.replay={qualifies:false,...pins.common}
    console.log('Verified both measured builds. The standalone server renders on request.')
  }
  const tls=certificate(lab.home)
  if(values.isolated){
    containers=(await import('./isolated.mjs')).isolated(lab)
    console.log('Linux containers on private loopback. B has one executable and six system libraries.',lab.report.builds.B.executable)
  }
  browser=await testBrowser({headless:!interactive})
  if(interactive){
    terminal=createInterface({input:process.stdin,output:process.stdout})
    console.log('Follow the browser and press Return in this terminal at each stop. The demo clicks for you.')
  }
  const {A,B}=lab.report.builds
  const cases=[],frames=[]
  console.log('A',A.version,'Blood + Node.js → B',B.version,'Blood +',B.js,'→ A')
  for(const js of [true,false]){
    console.log(js?'\nInteractive React pages':'\nBrowser JavaScript disabled')
    const controller=new AbortController()
    const cancel=()=>controller.abort()
    terminal?.once('SIGINT',cancel)
    const deployment=containers?.create()
    let result
    try{
      result=await exercise(lab,tls,browser,['blood','standalone'],js,async(page,message,counts)=>{
        if(interactive)await page.bringToFront()
        console.log(message)
        if(values.record){
          // At the traffic switch the original tab is unchanged. Keep
          // its overlap counts, without embedding the same screen twice.
          const image=frames.length%6===1?null:(await page.screenshot()).toString('base64')
          frames.push({js,...counts,image})
        }
        if(interactive)await terminal.question('Return to continue > ',{signal:controller.signal})
      },deployment,values['lose-reply']?async()=>{
        console.log('HTTP 502. B stopped after commit, before it sent headers. Both replicas confirmed Blue Hour.')
        console.log('Check the shelf with a new GET. Never refresh a POST or submit it again.')
        if(interactive)await terminal.question('Return to check Saved picks > ',{signal:controller.signal})
      }:undefined)
    }finally{
      terminal?.off('SIGINT',cancel)
      deployment?.store.close()
    }
    const {posts,forwardedPosts}=result.proxy
    cases.push(result)
    console.log('Verified',result.shopSessions,'shelves,',posts,'submissions,',forwardedPosts,
      'forwarded POSTs,',result.executions,'actions and',result.committedRevisions,'account revision.')
  }
  const report={...lab.report,
    isolated:Boolean(containers),browser:process.env.VESSEL_TEST_BROWSER??'chrome',version:browser.version(),
    cases,finished:new Date().toISOString()}
  if(values.record){
    const page=walkthrough(report,frames)
    writeFileSync(values.record,page,{flag:'wx'})
    await verifyWalkthrough(browser,values.record)
    console.log('Verified offline walkthrough at 320, 390 and 1440 pixels',values.record)
  }
  if(values.output)writeFileSync(values.output,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  console.log('Passed both ways with no lost saves or replays.')
} catch(error){
  if(error.code!=='ABORT_ERR')throw error
  console.log('Demo cancelled. Stopping test services.')
  process.exitCode=130
} finally {
  terminal?.close()
  try{await browser?.close()}finally{
    try{containers?.close()}finally{lab.cleanup()}
  }
}
