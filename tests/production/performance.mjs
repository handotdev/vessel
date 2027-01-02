// Check every underlying report before combining performance findings.
// No path here promotes a release. Native x64 and hosted evidence are external.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { lstatSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { digest, json } from '../support.mjs'
import { verifyPostgresApps } from './postgres/rebuild.mjs'
import { verifyWindows } from './performance-windows.mjs'
import { completedBursts, includeCompleted } from './completed-bursts.mjs'

const modes=['default','standalone','standaloneLive']
const prefix=(name,keys)=>keys.map(k=>name+'/'+k)

export function decisions({proof,rollout,mixed,live,storefront,postgres,retention,forms}){
  const {commit,receipt,previous,comparison,full,sdk}=proof
  assert.equal(rollout.commit,commit)
  assert.equal(rollout.receipt,receipt)
  assert.deepEqual(rollout.measured,{full,live:comparison})
  assert.equal(mixed.archives.current.integrity,sdk)
  assert.equal(live.soak,true)
  assert.equal(live.tools,commit)
  for(const [key,value] of Object.entries({release:commit,receipt,comparison,previous,machine:mixed.machine})){
    assert.deepEqual(live.inputs[key],value,'Changed live input '+key)
  }
  for(const [key,value] of Object.entries({commit,receipt,previous})){
    assert.equal(storefront.inputs[key],value,'Changed storefront input '+key)
  }
  assert.deepEqual(storefront.machine,{...mixed.machine,commit})
  assert.equal(!!forms,!!proof.forms)
  if(forms){
    assert.equal(forms.pilot,false)
    assert.deepEqual(forms.machine,storefront.machine)
    for(const [key,value] of Object.entries({commit,receipt,previous,sdk})){
      assert.equal(forms.pins[key],value,'Changed form input '+key)
    }
  }
  // The retention build adds a sampling timer. Only the SDK, version
  // and source revision are shared. Verify each actual build separately.
  for(const key of ['previous','candidate']){
    const {build:timed,...a}=postgres.pins[key]
    const {build:sampled,...b}=retention.pins[key]
    assert.match(timed,/^[a-f0-9]{16}$/)
    assert.match(sampled,/^[a-f0-9]{16}$/)
    assert.notEqual(timed,sampled,'Missing PostgreSQL retention instrumentation for '+key)
    assert.deepEqual(a,b)
  }
  assert.equal(retention.pins.revision,commit)
  assert.deepEqual(postgres.machine,retention.machine)
  assert.equal(postgres.machine.commit,commit)
  assert.equal(postgres.pins.revision,commit)
  assert.equal(postgres.pins.previous.sdk,mixed.archives.previous.integrity)
  assert.equal(postgres.pins.candidate.sdk,sdk)
  const pg=Object.keys(postgres.summary)
  assert.deepEqual(postgres.blocked,pg.filter(k=>postgres.summary[k].consistent))
  const pgWatch=pg.filter(k=>postgres.summary[k].investigate&&!postgres.summary[k].consistent)
  const base=rollout.decisions
  assert.deepEqual(Object.keys(base).sort(),modes)
  assert.deepEqual(base.standaloneLive.blocked.filter(k=>k.startsWith('live/')).sort(),
    prefix('live',live.inputs.comparisonBlocks).sort())
  return Object.fromEntries(modes.map(key=>{
    const ordinary=key==='default'
    const prior=base[key]
    assert.equal(prior.beta,prior.blocked.length?'blocked':'unverified')
    const shop=storefront.byEngine[ordinary?'blood':'standalone']
    const blocked=[...prior.blocked,...prefix('storefront',shop.investigate)]
    const watch=[...prior.watch]
    if(forms){
      const engine=ordinary?'blood':'standalone'
      const selected=rows=>prefix('forms',rows.filter(r=>r.engine===engine).map(r=>r.key))
      blocked.push(...selected(forms.summary.alerts))
      watch.push(...selected(forms.summary.watch))
    }
    if(ordinary){
      blocked.push(...prefix('postgres',postgres.blocked))
      watch.push(...prefix('postgres',pgWatch))
    }
    return [key,{beta:blocked.length?'blocked':'unverified',blocked,watch}]
  }))
}

export function verifyExit(cwd,args,env,expected,log='inherit'){
  const monitor=new URL('review-exit.mjs',import.meta.url).href
  const result=spawnSync(process.execPath,['--import',monitor,...args],{
    cwd,env,stdio:['ignore',log,log,'pipe'],encoding:'utf8'
  })
  if(result.error)throw result.error
  assert.equal(result.signal,null,'Verifier interrupted '+args[0])
  assert.equal(result.output[3],String(expected),'Verifier failed or disagreed with findings for '+args[0])
  assert.equal(result.status,expected,'Unexpected exit for '+args[0])
}

async function run(){
  const inputs=['checkout','from','receipt','rollout','live','storefront','postgres','retention']
  const options=Object.fromEntries([...inputs,'forms','output','check'].map(k=>[k,{type:'string'}]))
  const {values:v}=parseArgs({options})
  assert(inputs.every(k=>v[k])&&!!v.output!==!!v.check,
    'Use --checkout --from --receipt --rollout --live --storefront --postgres --retention and --output or --check')
  assert.match(v.receipt,/^[a-f0-9]{64}$/)
  const dir=resolve(v.checkout),from=resolve(v.from),folder=resolve(v.rollout)
  const files={
    receipt:join(dir,'.work/npm-release/receipt.json'),previous:from,
    comparison:join(folder,'live.json'),full:join(folder,'mixed/summary.json'),
    overload:join(folder,'mixed/final-overload.json'),
    rollout:join(folder,'verdict.json'),live:resolve(v.live,'index.json'),
    storefront:resolve(v.storefront,'budget.json'),postgres:resolve(v.postgres),retention:resolve(v.retention)
  }
  if(v.forms)files.forms=resolve(v.forms)
  const hashes=()=>Object.fromEntries(Object.entries(files).map(([k,file])=>{
    assert(lstatSync(file).isFile(),'Expected a file for '+k)
    return [k,digest(file)]
  }))
  const before=hashes()
  assert.equal(before.receipt,v.receipt,'The release differs from the original receipt')
  const {commit,release}=json(files.receipt)
  const env={...process.env,npm_config_offline:'true',RECEIPT_DIGEST:v.receipt,VESSEL_NPM_VERSION:release.version}
  const verify=()=>verifyExit(dir,['.github/scripts/release-receipt.mjs','verify'],env,0)
  verify()
  const proof={...before,commit,sdk:release.framework.integrity}
  const rollout=json(files.rollout),live=json(files.live),mixed=json(files.full)
  const storefront=json(files.storefront)
  const postgres=json(files.postgres).comparison,retention=json(files.retention).load
  const forms=v.forms?json(files.forms):undefined
  const result=decisions({proof,rollout,live,mixed,storefront,postgres,retention,forms})
  const runCheck=(script,args,blocked=false)=>{
    console.log('Checking',script,...args)
    verifyExit(dir,['tests/production/'+script+'.mjs','--from',from,...args],env,Number(blocked))
  }
  runCheck('beta',['--dir',folder,'--check'],modes.some(k=>rollout.decisions[k].blocked.length))
  runCheck('live-series',['--comparison',files.comparison,'--soak','--check',resolve(v.live)])
  runCheck('storefront/budget',['--check',resolve(v.storefront)],
    Object.values(storefront.byEngine).some(e=>e.investigate.length))
  if(forms){
    const args=[join(import.meta.dirname,'storefront/forms.mjs'),'--checkout',dir,'--receipt',v.receipt,
      '--from',from,'--check',files.forms]
    verifyExit(dir,args,env,Number(forms.summary.alerts.length>0))
  }
  runCheck('postgres',['--compare','--check',files.postgres],postgres.blocked.length>0)
  runCheck('postgres',['--retention','--check',files.retention])
  await verifyPostgresApps(dir,from,postgres,retention)
  verify()
  assert.deepEqual(hashes(),before,'Inputs changed while checking performance')
  assert.equal(mixed.receipts.overload.sha256,proof.overload,'The burst trace differs from the rehearsal')
  const count=verifyWindows({rollout:folder,series:resolve(v.live),store:resolve(v.storefront)},
    {proof,mixed,live,storefront,postgres,retention,forms})
  console.log('Verified',count,'non-overlapping measurement intervals')
  const completed=completedBursts(json(files.overload))
  assert.equal(digest(files.overload),proof.overload,'Changed burst trace')
  includeCompleted(result,completed)
  const report={format:2,qualifies:false,proof,decisions:result,completed}
  if(v.output)writeFileSync(v.output,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  const output=v.output??v.check
  assert(lstatSync(output).isFile())
  assert.deepEqual(json(output),report,'Performance review changed')
  console.log('Local performance review',digest(output))
  for(const key of modes){
    console.log(key,JSON.stringify(result[key]))
    if(result[key].blocked.length)process.exitCode=1
  }
}

if(import.meta.main){
  try{await run()}catch(error){
    console.error(error)
    process.exitCode=2
  }
}
