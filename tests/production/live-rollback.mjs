// Exercise the exact --no-prerender executable from the paired live test.
// The proxy calls the stable slot A and the rotating slot B. In the long
// test either release can stay up while the other rotates.
import assert from 'node:assert/strict'
import {existsSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {json} from '../support.mjs'
import {testBrowser} from '../release-browser.mjs'
import {verifyPilot,verifySoak} from './audit.mjs'
import {pinLiveInputs} from './live-series.mjs'
import {checkLiveTabs} from './browser-audit.mjs'
import {exercise} from './browser.mjs'
import {prepare} from './lab.mjs'
import {assignSlots,livePlan,matchLiveBuilds} from './live-slots.mjs'
import {meter} from './measure.mjs'
import {certificate} from './proxy.mjs'
import {repeatSaves,reviewSaves} from './repeat-saves.mjs'
import {soak} from './soak.mjs'

const {values:{from,comparison,mode,output,check,direction,full,checkout,fingerprint}}=parseArgs({options:{
  full:{type:'boolean'},checkout:{type:'string'},fingerprint:{type:'string'},
  direction:{type:'string'},from:{type:'string'},comparison:{type:'string'},mode:{type:'string'},output:{type:'string'},check:{type:'string'}
}})
assert.ok(from&&comparison&&['browser','saves','pilot','soak'].includes(mode)&&!!output!==!!check,
  'Use --from <old SDK> --comparison <live.json> --mode browser|saves|pilot|soak [--full] [--direction upgrade|rollback] and --output <new file> or --check <saved file>')
if(output)assert.ok(!existsSync(output),'Choose a fresh path')
if(checkout!==undefined)assert.ok(fingerprint||process.env.RECEIPT_DIGEST,'Supply the archived receipt digest')
const pins=await pinLiveInputs(from,comparison,checkout===undefined?undefined:resolve(checkout),fingerprint)
const source=pins.measured
const interactive=mode==='browser'
const {slots,config,direction:transition}=livePlan(source.builds,mode,direction,full)

async function tabs(lab,tls){
  const browser=await testBrowser()
  try{
    const cases=[]
    for(const lost of [false,true])for(const js of [true,false]){
      let observed=0
      const row=await exercise(lab,tls,browser,['blood','standalone'],js,undefined,undefined,
        lost?async()=>{observed++}:undefined)
      assert.equal(observed,Number(lost))
      console.log('Live rollout',browser.version(),{js,lost,posts:row.proxy.posts,executions:row.executions})
      cases.push(row)
    }
    return {browser:process.env.VESSEL_TEST_BROWSER??'chrome',version:browser.version(),cases}
  }finally{await browser.close()}
}

const lab=prepare({from,candidate:pins.candidate,variant:false,publicPage:true,noPrerender:true})
try{
  const perf=meter(lab.home)
  const builds=assignSlots(lab.builds,slots)
  const {commit,...machine}=perf.machine
  assert.deepEqual(machine,pins.common.machine)
  matchLiveBuilds(source,lab.report)
  const inputs={mode,...pins.common,slots}
  function review(record){
    assert.equal(record.qualifies,false,'This check is additional evidence only')
    assert.deepEqual(record.inputs,inputs)
    assert.match(record.tools,/^[a-f0-9]{40}$/)
    const {trial}=record
    if(interactive)return checkLiveTabs(trial,source.builds)
    assert.deepEqual(trial.config,config)
    if(mode==='saves')return reviewSaves(trial.result,config)
    const {engine,peer}=config
    if(mode==='pilot'){
      verifyPilot(trial,engine,peer)
      assert.throws(()=>verifySoak(trial,engine,peer),/Incomplete soak/)
      return {pilot:true,requests:trial.result.measured.total}
    }
    const r=verifySoak(trial,engine,peer)
    return {requests:r.requests,cycles:r.cycles,forms:r.forms,executions:r.executions,
      shopSessions:r.shopSessions,withdrawalsInFlight:r.withdrawalsInFlight,memoryReview:r.memoryReview,
      rssMiB:r.rssMiB,fds:r.fds,scheduled:r.scheduled,rate:r.rps}
  }
  if(output){
    const tls=certificate(lab.home)
    const serving={...lab,builds}
    const trial=interactive?await tabs(serving,tls):{config,result:mode==='saves'
      ?await repeatSaves(serving,tls,config)
      :await soak(serving,tls,perf,config)}
    writeFileSync(output,JSON.stringify({qualifies:false,tools:commit,inputs,trial},null,2)+'\n',{flag:'wx'})
  }
  const record=json(check??output)
  const summary=review(record)
  const changes=[
    r=>r.inputs.comparison='x',r=>r.inputs.receipt='x',r=>r.inputs.source='x',
    r=>r.inputs.slots.A.version=r.inputs.slots.B.version,
    r=>r.inputs.slots.A.build=r.inputs.slots.B.build,
    r=>r.inputs.slots[transition==='upgrade'?'B':'A'].executable=source.builds.A.executable,
    r=>r.inputs.slots={A:slots.B,B:slots.A},
    r=>r.qualifies=true,
    ...(interactive?[r=>r.trial.cases.pop(),r=>r.trial.cases[1].proxy.forwardedPosts++,
      r=>r.trial.cases[2].lostBeforeHeaders=false,r=>r.trial.cases[0].proxy.statuses[500]=1,
      r=>r.trial.cases[3].expectedErrors.shift(),r=>r.trial.cases[1].writes.pop()]:mode==='saves'?[
      r=>r.trial.config.users--,r=>r.trial.result.processes.A--,r=>r.trial.result.launches[1].completedSteps++,
      r=>r.trial.result.samples[5].slot='B',r=>r.trial.result.samples[5].counts.observed--,
      r=>r.trial.result.samples[8].counts.executions++,r=>r.trial.result.samples[2].timing.total--,
      r=>r.trial.result.proxy.statuses[303]++
    ]:[r=>r.trial.config.seconds--,
      r=>r.trial.result.checks.executions++,r=>r.trial.result.observations[0].write.status=500])
  ]
  for(const mutate of changes){
    const tampered=structuredClone(record)
    mutate(tampered)
    assert.throws(()=>review(tampered),assert.AssertionError,String(mutate))
  }
  console.log('Verified live',transition,mode,JSON.stringify(summary),'rejected',changes.length,'incorrect reports')
  if(summary.memoryReview)process.exitCode=1
}finally{lab.cleanup()}
