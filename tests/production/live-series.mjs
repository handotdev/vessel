// Additional checks on the exact live executable. The combined beta test
// still owns the release decision, including the snapshot comparison.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { digest, json, root } from '../support.mjs'
import { verifyLiveComparison } from './audit.mjs'
import { livePlan } from './live-slots.mjs'
import { checkTestSpace } from './space.mjs'

export function seriesSteps(soak=false){
  const pair=mode=>['upgrade','rollback'].map(direction=>({mode,direction,key:mode+'-'+direction}))
  return [
    {mode:'saves',key:'saves'},
    ...['chrome','firefox','webkit'].map(browser=>({mode:'browser',browser,key:browser})),
    ...pair('pilot'),...(soak?pair('soak'):[])
  ]
}

async function integrity(file){
  assert.ok(lstatSync(file).isFile(),'Expected a regular SDK or runtime archive')
  const hash=createHash('sha512')
  for await(const bytes of createReadStream(file))hash.update(bytes)
  return 'sha512-'+hash.digest('base64')
}

export async function pinLiveInputs(from,comparison,checkout=root,fingerprint){
  const stage=join(checkout,'.work/npm-release'),receipt=join(stage,'receipt.json')
  const inputs={receipt:digest(receipt),comparison:digest(comparison),previous:digest(from)}
  if(fingerprint!==undefined)assert.equal(inputs.receipt,fingerprint,'Unexpected release receipt')
  const {release,commit,manifestSHA256}=json(receipt),report=json(comparison)
  assert.equal(digest(join(stage,'manifest.json')),manifestSHA256,'Changed release manifest')
  assert.deepEqual(json(join(stage,'manifest.json')),release)
  const result=verifyLiveComparison(report)
  assert.equal(report.machine.commit,commit,'The live comparison and receipt refer to different commits')
  if(process.env.RECEIPT_DIGEST)assert.equal(inputs.receipt,process.env.RECEIPT_DIGEST,'Unexpected release receipt')
  assert.ok(report.builds.B.jsWire<=report.builds.A.jsWire&&report.builds.B.jsBytes<=report.builds.A.jsBytes)
  const {A,B}=report.builds
  assert.equal(A.sdk,await integrity(from),'The previous SDK differs from the comparison')
  assert.equal(B.sdk,release.framework.integrity,'The measured SDK differs from the release')
  assert.equal(B.version,release.version,'The measured version differs from the release')
  assert.deepEqual(report.runtime,release.runtimes[report.target],'The measured runtime differs from the release')
  for(const item of [release.framework,report.runtime]){
    assert.equal(basename(item.filename),item.filename)
    const path=join(stage,item.filename)
    assert.equal(lstatSync(path).size,item.size,'Changed archive length for '+item.filename)
    assert.equal(await integrity(path),item.integrity,'Changed archive contents for '+item.filename)
  }
  const {commit:revision,...machine}=report.machine
  assert.deepEqual({receipt:digest(receipt),comparison:digest(comparison),previous:digest(from)},inputs,
    'The release inputs changed during verification')
  const common={...inputs,
    release:revision,machine,source:report.live.source,comparisonBlocks:result.consistent}
  const builds=report.builds
  const {slots}=livePlan(builds,'saves')
  return {common,builds,slots,candidate:{stage,manifest:release},
    measured:{node:report.node,target:report.target,runtime:report.runtime,live:report.live,builds}}
}

function indexEntry(file,step,pins,tools){
  assert.ok(lstatSync(file).isFile(),'Each step needs its own regular report')
  const saved=json(file)
  assert.equal(saved.qualifies,false)
  assert.match(saved.tools,/^[a-f0-9]{40}$/)
  assert.equal(saved.tools,tools,'Keep the same rehearsal code across the series')
  const {mode,direction,browser,key}=step
  const {slots,config}=livePlan(pins.builds,mode,direction)
  assert.deepEqual(saved.inputs,{mode,...pins.common,slots},'Different release, comparison or direction for '+key)
  if(browser)assert.equal(saved.trial.browser,browser)
  else assert.deepEqual(saved.trial.config,config)
  return {key,sha256:digest(file)}
}

export function runSeries({folder,check=false,soak=false,pins,tools},invoke){
  const steps=seriesSteps(soak)
  const index=join(folder,'index.json')
  const collect=()=>({format:1,qualifies:false,soak,tools,inputs:pins.common,slots:pins.slots,
    reports:steps.map(step=>indexEntry(join(folder,step.key+'.json'),step,pins,tools))})
  function checkNames(){
    const names=steps.map(s=>s.key+'.json')
    if(check)names.push('index.json')
    assert.deepEqual(readdirSync(folder).sort(),names.sort(),
      'Keep only the expected reports in the series directory and use the same --soak setting')
  }
  if(check){
    assert.ok(lstatSync(folder).isDirectory()&&lstatSync(index).isFile())
    tools??=json(index).tools
    checkNames()
    assert.deepEqual(collect(),json(index),'The saved series changed before review')
  }else{
    checkTestSpace(root,'live series setup')
    // Never combine a prefix from a failed trial with a later attempt.
    mkdirSync(folder)
  }
  const reports=[]
  for(const step of steps){
    const file=join(folder,step.key+'.json')
    checkTestSpace(folder,'live series '+step.key)
    invoke(step,file,check)
    reports.push(indexEntry(file,step,pins,tools))
  }
  checkNames()
  const complete=collect()
  assert.deepEqual(reports,complete.reports,'A report changed during the rehearsal')
  if(check)assert.deepEqual(complete,json(index))
  else writeFileSync(index,JSON.stringify(complete,null,2)+'\n',{flag:'wx'})
  return complete
}

if(import.meta.main){
  const {values}=parseArgs({options:{
    from:{type:'string'},comparison:{type:'string'},output:{type:'string'},check:{type:'string'},
    plan:{type:'boolean'},soak:{type:'boolean'}
  }})
  assert.ok(values.from&&values.comparison&&[values.output,values.check,values.plan].filter(Boolean).length===1,
    'Use --from <previous SDK> --comparison <live.json> [--soak] and --plan, --output <new folder> or --check <folder>')
  const from=resolve(values.from),comparison=resolve(values.comparison)
  const pins=await pinLiveInputs(from,comparison)
  const soak=!!values.soak
  console.log('Previous',pins.slots.A.version,'live',pins.slots.B.version,pins.slots.B.executable)
  console.log('Steps',seriesSteps(soak).map(step=>step.key).join(', '))
  if(!soak)console.log('Quick run. Skipping the hour-long upgrade and rollback trials.')
  if(pins.common.comparisonBlocks.length)console.log('Open live performance findings',pins.common.comparisonBlocks)
  if(!values.plan){
    const folder=resolve(values.output??values.check),check=!!values.check
    const revision=()=>execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()
    const tools=check?undefined:revision()
    runSeries({folder,check,soak,pins,tools},(step,file,review)=>{
      const {mode,direction,browser,key}=step
      const env={...process.env,npm_config_offline:'true',RECEIPT_DIGEST:pins.common.receipt}
      if(browser){
        env.VESSEL_TEST_BROWSER=browser
        const cache=env['VESSEL_'+browser.toUpperCase()+'_CACHE']
        if(cache)env.PLAYWRIGHT_BROWSERS_PATH=cache
      }
      console.log(new Date().toISOString(),review?'Checking':'Running',key)
      execFileSync(process.execPath,['tests/production/live-rollback.mjs','--from',from,
        '--comparison',comparison,'--mode',mode,...(direction?['--direction',direction]:[]),
        review?'--check':'--output',file],{cwd:root,env,stdio:'inherit'})
    })
    console.log(check?'Reviewed':'Recorded',join(folder,'index.json'),'as supplemental evidence only.')
  }
}
