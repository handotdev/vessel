import assert from 'node:assert/strict'
import { liveOnlyBaseline } from './baseline.mjs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { digest, json, root } from '../support.mjs'
import { checked, websiteSDK } from '../test-sdk.mjs'
import { engines, verifyBuilds, verifyBuildTimings, verifyComparison, verifySoak, verifySwitches, verifyWire } from './audit.mjs'
import { verifyContention } from './contention.mjs'
import { verifyPressure } from './pressure.mjs'
import { verifyFirst, verifyHeld, verifyResilience } from './resilience.mjs'
import { verifyTabs } from './tabs.mjs'
import { checkRecovery } from './overload-audit.mjs'
import { reportMarkdown } from './report.mjs'
import { verifyContract } from './contract.mjs'
import { verifyBrowserCases } from './browser-audit.mjs'

const target=process.platform+'-'+process.arch
const stage=join(root,'.work/npm-release')
function bind(manifest,directory){
  const runtime=manifest.runtimes[target]
  const bytes=checked(directory,runtime)
  const raw=execFileSync('tar',['-xOzf','-','package/runtime/host.json'],{input:bytes})
  assert.equal(createHash('sha256').update(raw).digest('hex'),runtime.descriptor)
  const host=JSON.parse(raw)
  assert.equal(host.target,target)
  assert.equal(host.version,runtime.version)
  return {...manifest,host:host.sha256}
}

function browserReport(report,name){
  const {browser}=report
  const totals=verifyBrowserCases(report,name)
  const {faultResults,concurrency}=verifyResilience(report)
  return {version:browser.version,cases:browser.cases.length,totals,switches:verifySwitches(browser.switches),
    held:verifyHeld(report.held),contention:verifyContention(report.contention,report.builds.A),
    pressure:verifyPressure(report.pressure,report.builds.A),
    tabs:verifyTabs(browser.tabs),
    first:verifyFirst(browser.first,report.shelves,true),
    submissions:browser.cases.reduce((n,c)=>n+c.proxy.posts,0),faultResults,concurrency}
}

const {values:{from,dir,output,mixed,report:markdown}}=parseArgs({options:{
  from:{type:'string'},dir:{type:'string'},output:{type:'string'},mixed:{type:'boolean'},report:{type:'string'}
}})
assert.ok(from&&dir,'Pass --from and --dir')
const before=websiteSDK(from,{runtimeTarget:target})
const current=bind(json(join(stage,'manifest.json')),stage)
for(const item of [current.framework,current.generator])checked(stage,item)
const previous=bind(before.manifest,before.runtimeDir)
assert.equal(current.runtimes[target].hostSha256,current.host,'The current SDK must pin its host')
const pins={current,previous,target}
const summary={target,node:process.version,archives:{},receipts:{},browsers:{},engines:{}}
const identities=new Map()
let measurementCommit
for(const [label,pin] of Object.entries({previous,current}))
  summary.archives[label]={version:pin.version,integrity:pin.framework.integrity,host:pin.host,runtime:pin.runtimes[target]}
function read(lane,upgrade=true){
  const path=join(dir,'final-'+lane+'.json')
  console.log('Checking',lane)
  const report=json(path)
  assert.equal(report.node,process.version)
  const ids=verifyBuilds(report,pins,upgrade)
  // The titles change between rollout and steady-state tests. Within
  // each fixture require byte-identical binaries, including the app.
  const group=lane.endsWith('-public')?'public':lane==='overload'||lane==='builds'||lane.endsWith('-shop')?'steady':'rollout'
  for(const [side,build] of Object.entries(report.builds)){
    const key=[group,side,build.version].join('/')
    const {executable,id,embeddedId,js,jsWire,jsBytes,savedScripts}=build
    assert.match(embeddedId,/^[a-f0-9]{16}$/)
    if(group==='public'&&side==='A'&&liveOnlyBaseline(build))
      assert.notEqual(embeddedId,id,'Expected the older live build in '+lane)
    else assert.equal(embeddedId,id,'Inconsistent browser assets in '+lane)
    const signature={executable,id,embeddedId,js,jsWire,jsBytes,savedScripts}
    if(identities.has(key))assert.deepEqual(signature,identities.get(key),'Changed '+key+' in '+lane)
    else identities.set(key,signature)
  }
  summary.receipts[lane]={sha256:digest(path),...ids}
  if(report.machine){
    const {commit,...machine}=report.machine
    assert.equal(machine.os+'-'+machine.arch,target)
    assert.equal(machine.node,report.node)
    if(summary.machine)assert.deepEqual(summary.machine,machine,'Changed measurement host')
    else summary.machine=machine
    // The checkout may have moved on since qualification. Check the
    // recorded revisions against one another, independent of today's HEAD.
    assert.ok(typeof commit==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit),'Missing measurement commit for '+lane)
    measurementCommit??=commit
    assert.equal(commit,measurementCommit,'Different measurement commit for '+lane)
    summary.receipts[lane].commit=commit
  }else assert.ok(report.browser&&['chrome','firefox','webkit'].includes(lane),'Missing machine for '+lane)
  return report
}

for(const name of ['chrome','firefox','webkit'])summary.browsers[name]=browserReport(read(name),name)
const wireFile=join(dir,'final-wire.json')
const wire=json(wireFile)
assert.equal(wire.node,process.version)
assert.equal(wire.browser,summary.browsers.chrome.version)
summary.delivery=verifyWire(wire,pins)
summary.receipts.wire={sha256:digest(wireFile),executables:[wire.builds.A.executable,wire.builds.B.executable]}
const routingFile=join(dir,'final-routing.json')
const compatFile=join(dir,'final-compat.json')
summary.contract=verifyContract(json(routingFile),json(compatFile),pins,summary.browsers.chrome.version)
summary.receipts.routing={sha256:digest(routingFile),executables:summary.contract.policies.map(p=>p.executable)}
summary.receipts.compat={sha256:digest(compatFile),executables:[summary.contract.compatibilityExecutable]}
const overload=read('overload')
summary.builds=verifyBuildTimings(read('builds'))
for(const engine of engines){
  const blocked=[],watch=[]
  const item={blocked,watch,overload:checkRecovery(overload,engine)}
  for(const [key,metric] of Object.entries(item.overload.summary)){
    if(metric.investigate)(metric.consistent?blocked:watch).push('overload/'+key)
  }
  const compile=summary.builds.summary[engine==='blood'?'regularMs':'standaloneMs']
  if(compile.investigate)(compile.consistent?blocked:watch).push('build')
  for(const mix of ['shop','public']){
    const result=verifyComparison(read(engine+'-'+mix),engine,mix)
    for(const key of result.investigate)
      (result.consistent.includes(key)?blocked:watch).push(mix+'/'+key)
    item[mix]=result
  }
  item.soak=verifySoak(read('soak-'+engine,false),engine)
  if(item.soak.memoryReview)blocked.push('review retained memory trend')
  summary.engines[engine]=item
  console.log(engine,blocked.length?'BLOCKED':'local checks passed',JSON.stringify({blocked,watch}))
  if(blocked.length)process.exitCode=1
}
const transitions=[['blood','standalone'],['standalone','blood']]
const lane=([engine,peer])=>'upgrade-'+engine+'-'+peer
// A partially completed upgrade run must never silently become a shorter run.
if(mixed||transitions.some(pair=>existsSync(join(dir,'final-'+lane(pair)+'.json')))){
  summary.upgrades={}
  for(const pair of transitions){
    const name=lane(pair)
    const result=verifySoak(read(name),...pair)
    summary.upgrades[name]=result
    if(result.memoryReview){
      console.error(name,'BLOCKED pending retained memory review')
      process.exitCode=1
    }
  }
}
if(output)writeFileSync(output,JSON.stringify(summary,null,2)+'\n',{flag:'wx'})
if(markdown)writeFileSync(markdown,reportMarkdown(summary),{flag:'wx'})
console.log('Local evidence only. External review, native coverage and the real deployment remain separate.')
