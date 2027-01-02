// Opt-in. Nothing targets an external origin. Preserve reports with unique names.
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { prepare } from './lab.mjs'
import { certificate } from './proxy.mjs'
import { meter } from './measure.mjs'
import { soak } from './soak.mjs'

const strings=Object.fromEntries(['mode','from','engine','peer','output','seconds','users','cycles','rate',
  'warm','cooldown','limit','rounds','mix','idle','probe','signed-interval'].map(key=>[key,{type:'string'}]))
const {values}=parseArgs({options:strings})
const {mode='soak',engine='blood',from,peer=engine,output,mix='shop'}=values
for(const item of [engine,peer])assert.ok(['blood','standalone'].includes(item))
assert.ok(['soak','compare','control'].includes(mode))
const control=mode==='control'
assert.ok(output&&!existsSync(output),'Choose a fresh --output file')
assert.ok(mix==='shop'||(mode!=='soak'&&mix==='public'))
const config={mode,engine,peer,mix}
if(values.probe!==undefined){
  assert.ok(mode==='compare','Only compare mode supports probes')
  if(['account','files'].includes(values.probe))assert.equal(mix,'shop','Use the shop workload for this probe')
  else{
    assert.equal(mix,'public','Use these probes on public comparisons')
    assert.ok(['html-first','data-first','all-live','file-gaps','varied','dynamic','opt-in'].includes(values.probe))
  }
  config.probe=values.probe
}
const defaults=mode==='soak'?{rate:320,seconds:3600,cycles:120,users:10000,warm:5,limit:64,cooldown:12}:
  config.probe==='files'?(await import('./compare.mjs')).pairedPlan:
  {rate:640,seconds:10,rounds:8,users:512,warm:3,limit:64}
for(const [key,value] of Object.entries(defaults)){
  const n=Number(values[key]??value)
  if(config.probe==='files')assert.equal(n,value,'File probe requires --'+key+' '+value)
  assert.ok(Number.isSafeInteger(n)&&n>0,key)
  config[key]=n
}
const samePackage=config.probe==='opt-in'
if(values['signed-interval']!==undefined){
  assert.ok(samePackage,'Only the opt-in diagnostic can vary the signed-in share')
  const interval=Number(values['signed-interval'])
  assert.ok(Number.isSafeInteger(interval)&&interval>=4&&interval%2===0&&config.rate%interval===0,
    'Use an even interval of at least four requests, dividing the arrival rate')
  config.signedInterval=interval
}
if(mode!=='soak'){
  if(control)assert.equal(from,undefined,'Omit --from when comparing two launches of the candidate')
  else if(samePackage)assert.equal(from,undefined,'Omit --from for the same-package prerender comparison')
  else assert.ok(from,'Use --from with the verified release archive')
  assert.equal(engine,peer)
  assert.equal(config.rounds%2,0)
  if(values.idle!==undefined){
    config.idle=Number(values.idle)
    assert.ok(Number.isSafeInteger(config.idle)&&config.idle>=11,'Wait for proxy and listener idle deadlines')
  }
  for(const key of ['cycles','cooldown'])assert.equal(values[key],undefined,key+' only applies to a soak')
}
if(mode==='soak'){
  // Without --from both processes exercise the candidate. With --from
  // the persistent A process runs the previous release for the entire hour.
  if(from!==undefined)assert.ok(from.trim(),'Expected a path to the previous SDK')
  assert.equal(values.rounds,undefined,'rounds only applies to a comparison')
  assert.equal(values.idle,undefined,'Use --cooldown after a soak')
}
console.log('Starting',JSON.stringify(config))
const publicPage=samePackage||config.probe==='dynamic'?config.probe:mix==='public'
const lab=prepare({from,variant:mode==='soak',publicPage,names:control?['B']:undefined})
try {
  const tls=certificate(lab.home)
  const perf=meter(lab.home)
  const method=control?'candidateControl':samePackage?'comparePrerender':'compare'
  const run=mode==='soak'?soak:(await import('./compare.mjs'))[method]
  const result=await run(lab,tls,perf,config)
  const report={...lab.report,machine:perf.machine,config,result,finished:new Date().toISOString()}
  if(config.probe==='files')report.qualifies=false
  if(control){
    // Both process labels use the very same compiled app. Keep the
    // control distinct from a release comparison in every receipt.
    report.builds={A:lab.report.builds.B,B:lab.report.builds.B}
    report.qualifies=false
  }
  writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  console.log('Verified',output,JSON.stringify(result.measured?.scheduled??result.summary))
} finally {lab.cleanup()}
