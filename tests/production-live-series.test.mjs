import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { digest } from './support.mjs'
import { pinLiveInputs, runSeries, seriesSteps } from './production/live-series.mjs'
import { livePlan } from './production/live-slots.mjs'

function trial(t,soak=false){
  const home=mkdtempSync(join(tmpdir(),'vessel-live-series-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const folder=join(home,'fresh')
  const builds={
    A:{version:'older',sdk:'old',id:'regular'},
    B:{version:'next',sdk:'new',embeddedId:'embedded',executable:'signed',
      verified:{build:'embedded',sha256:'signed',verified:true,prerenderDisabled:true,prerendered:0}}
  }
  const pins={common:{receipt:'receipt',comparison:'comparison',previous:'previous',
    release:'release',machine:{cpu:'test'},source:'identical',comparisonBlocks:[]},builds,
    slots:livePlan(builds,'saves').slots}
  const tools='9'.repeat(40)
  const opts={folder,soak,pins,tools},calls=[]
  const run=(step,file,check,alter=()=>{})=>{
    calls.push([step.key,check])
    if(check)return
    const {mode,direction,browser}=step
    const {config,slots}=livePlan(builds,mode,direction)
    // The subprocess owns the full assertions on each trial. These
    // synthetic results check only the ordering and binding between trials.
    const row=structuredClone({tools,qualifies:false,inputs:{mode,...pins.common,slots},
      trial:browser?{browser}:{config}})
    alter(step.key,row)
    writeFileSync(file,JSON.stringify(row),{flag:'wx'})
  }
  return {opts,run,calls,folder,index:join(folder,'index.json')}
}

for(const soak of [false,true])test('review a completed '+(soak?'two hour':'quick')+' series in the same order',t=>{
  const {opts,run,calls,index}=trial(t,soak)
  const ordered=['saves','chrome','firefox','webkit','pilot-upgrade','pilot-rollback']
  if(soak)ordered.push('soak-upgrade','soak-rollback')
  assert.deepEqual(seriesSteps(soak).map(s=>s.key),ordered)
  const saved=runSeries(opts,run)
  assert.equal(saved.qualifies,false)
  assert.equal(saved.soak,soak)
  assert.equal(saved.reports.length,ordered.length)
  const before=readFileSync(index,'utf8')
  assert.deepEqual(calls,ordered.map(name=>[name,false]))
  assert.throws(()=>runSeries(opts,run),/EEXIST/)
  assert.throws(()=>runSeries({...opts,check:true,soak:!soak},run),/--soak/)
  assert.deepEqual(runSeries({...opts,tools:undefined,check:true},run),saved)
  assert.deepEqual(calls.slice(ordered.length),ordered.map(name=>[name,true]))
  assert.equal(readFileSync(index,'utf8'),before)
})

test('a failed stage leaves its prefix without a completion index',t=>{
  const {opts,run,calls,folder,index}=trial(t,true)
  assert.throws(()=>runSeries(opts,(step,...rest)=>{
    if(step.key==='firefox')throw Error('browser test stopped')
    run(step,...rest)
  }),/browser test stopped/)
  assert.equal(calls.length,2)
  assert.deepEqual(readdirSync(folder).sort(),['chrome.json','saves.json'])
  assert.equal(existsSync(index),false)
  assert.throws(()=>runSeries({...opts,check:true},run))
})

test('reject substitutions, mixed versions and a shortened soak before writing an index',t=>{
  for(const [target,change] of [
    ['chrome',r=>r.trial.browser='firefox'],
    ['saves',r=>r.tools='8'.repeat(40)],
    ['webkit',r=>r.qualifies=true],
    ['pilot-upgrade',r=>r.inputs.previous='other'],
    ['pilot-rollback',r=>r.inputs.slots.A.executable='snapshot'],
    ['soak-upgrade',r=>r.trial.config.seconds=20],
    ['soak-rollback',r=>r.inputs.mode='pilot']
  ]){
    const {opts,run,index}=trial(t,true)
    assert.throws(()=>runSeries(opts,(...args)=>run(...args,(name,r)=>{
      if(name===target)change(r)
    })),assert.AssertionError)
    assert.equal(existsSync(index),false)
  }
})

test('review checks content before and after each subprocess runs',t=>{
  const {opts,run,folder}=trial(t)
  runSeries(opts,run)
  const first=join(folder,'saves.json')
  const replace=()=>writeFileSync(first,readFileSync(first,'utf8')+'\n')
  assert.throws(()=>runSeries({...opts,check:true},(step,...args)=>{
    run(step,...args)
    if(step.key==='firefox')replace()
  }),/changed/)
  assert.throws(()=>runSeries({...opts,check:true},()=>assert.fail('stale inputs')),/changed before review/)
})

test('a shortfall stops setup before creating the series directory',t=>{
  const {opts,run,calls,folder}=trial(t)
  const key='VESSEL_TEST_MIN_FREE_MIB'
  const original=process.env[key]
  try{
    process.env[key]=String(Number.MAX_SAFE_INTEGER)
    assert.throws(()=>runSeries(opts,run),{code:'ERR_VESSEL_TEST_SPACE'})
    assert.equal(existsSync(folder),false)
    assert.deepEqual(calls,[])
  }finally{
    if(original===undefined)delete process.env[key]
    else process.env[key]=original
  }
})

test('an unexpected report prevents completion',t=>{
  const {opts,run,folder,index}=trial(t)
  assert.throws(()=>runSeries(opts,(...args)=>{
    run(...args)
    if(args[0].key==='pilot-rollback')writeFileSync(join(folder,'extra.json'),'{}')
  }),/expected reports/)
  assert.equal(existsSync(index),false)
})

test('an archived demo rejects an unrelated receipt or changed manifest before compiling',async t=>{
  const home=mkdtempSync(join(tmpdir(),'vessel-live-stage-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const stage=join(home,'.work/npm-release')
  mkdirSync(stage,{recursive:true})
  const old=join(home,'old'),report=join(home,'sample.json')
  const receipt=join(stage,'receipt.json'),manifest=join(stage,'manifest.json')
  writeFileSync(old,'previous SDK')
  writeFileSync(report,'{}')
  writeFileSync(manifest,'{"version":"original"}')
  writeFileSync(receipt,JSON.stringify({manifestSHA256:digest(manifest),release:{version:'original'}}))
  await assert.rejects(pinLiveInputs(old,report,home,'0'.repeat(64)),/Unexpected release receipt/)
  writeFileSync(manifest,'{"version":"changed"}')
  await assert.rejects(pinLiveInputs(old,report,home,digest(receipt)),/Changed release manifest/)
  writeFileSync(receipt,JSON.stringify({manifestSHA256:digest(manifest),release:{version:'original'}}))
  await assert.rejects(pinLiveInputs(old,report,home,digest(receipt)),assert.AssertionError)
})
