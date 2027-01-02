// This file never authorizes a release. Compare the same page, compiler,
// targets and rollout evidence. Only the delivery policy changes.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { digest, json, root } from '../support.mjs'

export function scopes(summary,live) {
  const {blood,standalone}=summary.engines
  const upgrades=['upgrade-blood-standalone','upgrade-standalone-blood']
  assert.deepEqual(Object.keys(summary.upgrades).sort(),upgrades)
  const mixed=upgrades.filter(key=>summary.upgrades[key].memoryReview)
  const include=(blocked,watch)=>({
    beta:blocked.length||mixed.length?'blocked':'unverified',
    blocked:[...blocked,...mixed.map(key=>key+'/memory')],watch
  })
  // Build, overload, shop, worker memory and both upgrades stay in scope
  // for every executable. List the snapshot findings even if live passes.
  const liveCosts=field=>[
    ...standalone[field].filter(key=>!key.startsWith('public/')),
    ...live.investigate.filter(key=>live.consistent.includes(key)===(field==='blocked')).map(key=>'live/'+key)
  ]
  assert.ok(live.consistent.every(key=>live.investigate.includes(key)))
  return {
    default:include(blood.blocked,blood.watch),
    standalone:include(standalone.blocked,standalone.watch),
    standaloneLive:include(liveCosts('blocked'),liveCosts('watch'))
  }
}

export function recordScope({dir,from,home,report,result,path,verdict}){
  const stage=join(root,'.work/npm-release')
  const receipt=join(stage,'receipt.json')
  const hash=digest(receipt)
  const {commit,release}=json(receipt)
  assert.equal(report.machine.commit,commit,'The live test and the pack need the same revision')
  execFileSync(process.execPath,['.github/scripts/release-receipt.mjs','verify'],{
    cwd:root,env:{...process.env,RECEIPT_DIGEST:process.env.RECEIPT_DIGEST??hash},stdio:'inherit'
  })
  const output=join(home,'qualification.json')
  const check=spawnSync(process.execPath,['tests/production/gate.mjs','--mixed','--from',from,'--dir',dir,'--output',output],
    {cwd:root,stdio:'inherit'})
  if(check.error)throw check.error
  assert.equal(check.signal,null)
  const gate=json(output)
  assert.deepEqual(gate,json(join(dir,'summary.json')),'The saved decision differs from the raw evidence')
  const {A,B}=report.builds
  const snapshot=gate.receipts['standalone-public']
  const {commit:revision,...machine}=report.machine
  assert.deepEqual(gate.machine,machine)
  assert.equal(snapshot.commit,revision)
  assert.equal(snapshot.executables[0],A.executable,'Use the exact same previous standalone app')
  assert.notEqual(snapshot.executables[1],B.executable,'The new live build must differ from the snapshot executable')
  assert.deepEqual([snapshot.a,snapshot.b],[A.id,B.id],'Compare identical regular builds')
  assert.deepEqual(snapshot.jsWire,[A.jsWire,B.jsWire])
  assert.deepEqual(snapshot.jsBytes,[A.jsBytes,B.jsBytes])
  assert.equal(gate.archives.previous.integrity,A.sdk)
  assert.equal(gate.archives.current.integrity,B.sdk)
  assert.equal(B.sdk,release.framework.integrity)
  assert.deepEqual(gate.archives.current.runtime,B.runtime)
  const decisions=scopes(gate,result)
  const failed=decisions.default.blocked.length||decisions.standalone.blocked.length
  assert.equal(check.status,failed?1:0,'Unexpected status from the mixed release check')
  const costs=({summary,workPairs})=>({cpu:summary.cpuUsPerRequest,p99:summary.msP99,
    signedHtml:workPairs['privateHtml/p50'],signedData:workPairs['privateData/p50']})
  const bundle={commit,target:gate.target,sdk:B.version,runtime:B.runtime.version,receipt:hash,
    measured:{full:digest(output),live:digest(path)},decisions,
    workloads:{snapshots:costs(gate.engines.standalone.public),live:costs(result)},
    note:'Local results only. Native hardware, independent review and the target deployment require separate evidence.'}
  writeFileSync(verdict,JSON.stringify(bundle,null,2)+'\n',{flag:'wx'})
  console.log('Local beta decisions',verdict,JSON.stringify(decisions))
  // Preserve a block even if the other scope was faster.
  if(failed||decisions.standaloneLive.blocked.length)process.exitCode=1
}
