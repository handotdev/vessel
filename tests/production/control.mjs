// Compare two launches of the candidate with the original release
// comparison. Neither run is trimmed or used to correct the other's cost.
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {parseArgs} from 'node:util'
import {digest,json} from '../support.mjs'
import {engines,verifyComparison,verifyControl} from './audit.mjs'

export function matchRuns(release,control){
  const {engine,mix}=release.config
  assert.ok(engines.includes(engine)&&['shop','public'].includes(mix))
  assert.equal(release.config.mode,'compare')
  assert.equal(release.machine.node,release.node)
  assert.equal(release.machine.os+'-'+release.machine.arch,release.target)
  assert.match(release.machine.commit,/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
  for(const field of ['machine','node','target','runtime'])
    assert.deepEqual(release[field],control[field],'Different '+field)
  assert.deepEqual(control.config,{...release.config,mode:'control'},'Different workload')
  const identity=({buildMs,regularBuildMs,...build})=>build
  assert.deepEqual(identity(release.builds.B),identity(control.builds.B),'Different candidate')
  const {sdk,executable,host,runtime}=release.builds.B
  assert.match(executable,/^[a-f0-9]{64}$/)
  assert.equal(host,runtime.hostSha256)
  assert.deepEqual(runtime,release.runtime)
  assert.notEqual(release.builds.A.sdk,sdk)
  assert.notEqual(release.builds.A.executable,executable)
}

export function launches(report){
  const rows=[]
  let start,end=0
  for(const [index,pair] of report.result.pairs.entries()){
    for(const name of pair.order){
      const {measured:m,warmup,checks}=pair[name]
      const opening=checks?.opening
      for(const phase of opening?[opening,warmup,m]:[warmup,m]){
        const begin=Date.parse(phase.start)
        assert.ok(begin>=end&&phase.wallMs>0,'Missing or overlapping measurements')
        start??=begin
        end=begin+phase.wallMs
      }
      rows.push({pair:index+1,name,order:pair.order,start:m.start,
        scheduledP99:m.scheduled.p99,serviceP99:m.service.p99,driverP99:m.delay.p99,
        peak:m.peak,queuePeak:m.queuePeak,arrivalClock:m.arrivalClock})
    }
  }
  const finish=Date.parse(report.finished)
  assert.ok(rows.length&&finish>=end,'Missing a complete timeline')
  return {start,finish,rows}
}

export function diagnose(release,control){
  matchRuns(release,control)
  const {engine,mix}=release.config
  const comparison=verifyComparison(release,engine,mix)
  const repeated=verifyControl(control)
  const samples=launches(release),identical=launches(control)
  assert.ok(samples.finish<=identical.start||identical.finish<=samples.start,'Overlapping measurements')
  const fields=new Set(['msP50','msP95','msP99','driverP99','serviceP99','cpuUsPerRequest',
    ...comparison.investigate,...repeated.investigate])
  function describe(verified,records){
    const measures={...verified.summary,...verified.workPairs}
    const costs=Object.fromEntries([...fields].map(k=>{
      assert.ok(measures[k],'Missing '+k)
      return [k,measures[k]]
    }))
    return {totals:verified.totals,consistent:verified.consistent,costs,launches:records.rows}
  }
  return {qualifies:false,engine,mix,commit:release.machine.commit,executable:release.builds.B.executable,
    comparison:describe(comparison,samples),identicalBuild:describe(repeated,identical)}
}

if(import.meta.main){
  const {values:{comparison,control,output}}=parseArgs({options:{
    comparison:{type:'string'},control:{type:'string'},output:{type:'string'}
  }})
  assert.ok(comparison&&control&&output,'Use --comparison <release.json> --control <control.json> --output <diagnosis.json>')
  const result=diagnose(json(comparison),json(control))
  result.inputs={comparison:digest(comparison),control:digest(control)}
  writeFileSync(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
  for(const [name,{costs,consistent}] of [['Release',result.comparison],['Identical build',result.identicalBuild]]){
    console.log(name,'consistent increases',JSON.stringify(consistent))
    for(const k of ['msP99','serviceP99','driverP99']){
      const {previous,candidate,worse}=costs[k]
      console.log(k,previous,'to',candidate,'ms,',worse,'pairs over 5%')
    }
  }
  console.log('Diagnostic only. All original release decisions still apply.')
}
