// An extra, deliberately separate test for --no-prerender. A qualifying
// snapshot run must still exercise public snapshots in the newer release.
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { digest, json } from '../support.mjs'
import { verifyComparison, verifyLiveComparison } from './audit.mjs'
import { compare } from './compare.mjs'
import { prepare } from './lab.mjs'
import { meter } from './measure.mjs'
import { recordScope } from './scope.mjs'
import { matchLiveBuilds } from './live-slots.mjs'
import { certificate } from './proxy.mjs'

const {values:{from,output,check,pilot,qualification,verdict}}=parseArgs({options:{
  from:{type:'string'},output:{type:'string'},check:{type:'string'},pilot:{type:'boolean'},
  qualification:{type:'string'},verdict:{type:'string'}
}})
assert.ok(from&&!!check!==!!output&&(!check||!pilot),
  'Use --from <previous SDK> with --output <new file> or --check <saved file>')
if(output)assert.ok(!existsSync(output),'Use a fresh file for each comparison')
if(qualification!==undefined||verdict!==undefined)
  assert.ok(check&&qualification&&verdict&&!existsSync(verdict),'Use --check, --qualification and a new --verdict file')

const config={mode:'compare',engine:'standalone',peer:'standalone',mix:'public',
  rounds:pilot?2:16,seconds:pilot?2:16,rate:800,warm:pilot?1:4,users:640,idle:pilot?0:11,limit:64,delivery:'live'}
const lab=prepare({from,variant:false,publicPage:true,noPrerender:true})
try{
  const perf=meter(lab.home)
  if(output){
    const result=await compare(lab,certificate(lab.home),perf,config)
    const report={...lab.report,machine:perf.machine,config,result,finished:new Date().toISOString()}
    writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  }
  const path=check??output
  const report=json(path)
  // Always compare with real builds, including when validating a saved run.
  function audit(r){
    assert.deepEqual(r.machine,perf.machine)
    matchLiveBuilds(r,lab.report)
    assert.equal(r.result.pairs.length,r.config.rounds)
    const {A,B}=r.builds
    assert.ok(B.jsWire<=A.jsWire&&B.jsBytes<=A.jsBytes,'Added browser bytes')
    for(const row of r.result.pairs)for(const {checks} of [row.A,row.B]){
      assert.equal(checks.verified,(r.config.seconds+r.config.warm)*r.config.rate)
      assert.equal(checks.live,checks.verified)
      assert.equal(checks.prerendered,0)
    }
    return verifyLiveComparison(r)
  }
  const noSubstitution=r=>assert.throws(()=>verifyComparison(r,'standalone','public'),assert.AssertionError)
  noSubstitution(report)
  console.log('Standalone live rendering',path,digest(path))
  if(pilot){
    assert.deepEqual(report.config,config)
    assert.throws(()=>audit(report),/full balanced qualification plan/)
    console.log('Pilot only. Both executables ran. The full comparison rejects this file.')
  }else{
    const result=audit(report)
    const changes=[
      r=>r.config.probe='dynamic', r=>delete r.config.delivery, r=>r.config.seconds--,
      r=>r.builds.B.sdk=r.builds.A.sdk, r=>r.live.source='x', r=>r.builds.B.verified.sha256='x', r=>r.builds.B.verified.prerenderDisabled=false,
      r=>r.builds.B.jsBytes++, r=>r.machine.commit='x', r=>r.result.pairs.pop(),
      r=>r.result.pairs[0].B.checks.prerendered++, r=>r.result.pairs[1].A.checks.live--,
      r=>r.result.pairs[2].B.measured.byWork.privateHtml.count--, r=>r.result.summary.msP99.candidate++
    ]
    for(const change of changes){
      const copy=structuredClone(report)
      change(copy)
      assert.throws(()=>audit(copy),assert.AssertionError,String(change))
    }
    const disguised=structuredClone(report)
    delete disguised.config.delivery
    delete disguised.live
    noSubstitution(disguised)
    console.log('Rejected',changes.length,'altered reports and both attempts to substitute a live comparison')
    console.log('Live only',JSON.stringify(result))
    if(result.consistent.length)process.exitCode=1
    if(qualification)recordScope({dir:qualification,from,home:lab.home,report,result,path,verdict})
  }
}finally{lab.cleanup()}
