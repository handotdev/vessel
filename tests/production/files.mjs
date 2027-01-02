// Opt-in shop diagnostic. Only fixed-size numerical measurements and
// workload names leave the driver. No additional requests are issued.
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import { writeFileSync } from 'node:fs'
import { digest, json } from '../support.mjs'
import { scheduledCounts, verifyComparison, verifyFileWorkload } from './audit.mjs'
import { paired } from './compare.mjs'
import { launches } from './control.mjs'
import { latencySeries, round } from './measure.mjs'

const files=['publicFile','browserAsset']

function histogram(rows,field){
  const h=latencySeries()
  for(const item of rows)h.record(item[field]/1000)
  return h.read()
}

// Average the same end-to-end tail requests at both stages. Pool integer
// samples before rounding, never subtract percentiles or average rounded means.
function summarizeTail(tail,limit){
  const mean=field=>round(tail.reduce((n,r)=>n+r[field],0)/tail.length/1000)
  return {count:tail.length,meanMs:mean(4),delayMs:mean(2),serviceMs:mean(3),
    driverMajority:tail.filter(r=>r[2]>r[3]).length,atLimit:tail.filter(r=>r[1]===limit).length}
}

export function fileStats(row,mode,config){
  assert.ok(files.includes(mode))
  const {fileSamples,measured,warmup}=row
  assert.deepEqual(Object.keys(fileSamples).sort(),[...files].sort())
  const samples=fileSamples[mode]
  const expected=measured.byWork[mode]
  const {longest,slow}=measured.tails
  const maximum=field=>Math.round(longest[field][field]*1000)
  assert.ok(Array.isArray(samples)&&samples.length===expected.count&&samples.length>0)
  const seen=new Map()
  for(const item of samples){
    assert.ok(Array.isArray(item)&&item.length===5&&item.every(Number.isSafeInteger))
    const [index,active,delay,service,total]=item
    assert.ok(index>=0&&index<measured.total&&!seen.has(index))
    seen.set(index,item)
    assert.deepEqual(scheduledCounts(config,index+warmup.total,1),{[mode]:1},'Unexpected shop position')
    assert.ok(active>=1&&active<=measured.peak)
    assert.ok(delay>=0&&service>=0&&total>0&&Math.abs(total-delay-service)<=1)
    assert.ok(delay<=maximum('delay')&&service<=maximum('service')&&total<=maximum('scheduled'))
    assert.ok(delay<=Math.round(measured.delay.max*1000)&&service<=Math.round(measured.service.max*1000))
    assert.ok(total<=Math.round(expected.max*1000))
  }
  for(const item of [...Object.values(longest),slow[mode]?.maxHandler,slow[mode]?.maxIngress]){
    if(item?.mode!==mode)continue
    const {index,active,delay,service,scheduled}=item
    assert.deepEqual(seen.get(index),[index,active,...[delay,service,scheduled].map(ms=>Math.round(ms*1000))])
  }
  // A duration rounded to 10,000 microseconds could be on either side
  // of the original, unrounded threshold.
  const slowCount=slow[mode]?.count??0
  assert.ok(samples.filter(r=>r[3]>10000).length<=slowCount&&slowCount<=samples.filter(r=>r[3]>=10000).length)
  const scheduled=histogram(samples,4)
  assert.deepEqual(scheduled,expected,'File samples must reproduce the complete scheduled summary')
  const tail=[...samples].sort((a,b)=>b[4]-a[4]||a[0]-b[0]).slice(0,Math.ceil(samples.length/100))
  return {count:samples.length,scheduled,delay:histogram(samples,2),service:histogram(samples,3),
    tail,slowestPercent:summarizeTail(tail,config.limit)}
}

function compareFiles(probe,mode){
  const tails={A:[],B:[]}
  const rows=probe.result.pairs.map(({order,A,B})=>{
    const side=(row,name)=>{
      const stats=fileStats(row,mode,probe.config)
      tails[name].push(...stats.tail)
      const metrics={}
      for(const f of ['scheduled','delay','service'])
        for(const p of ['p50','p95','p99'])metrics[f+'/'+p]=stats[f][p]
      return {metrics,slowestPercent:stats.slowestPercent,count:stats.count}
    }
    return {order,A:side(A,'A'),B:side(B,'B')}
  })
  const summary=paired(rows)
  const sides={}
  for(const name of ['A','B']){
    sides[name]={count:rows.reduce((s,row)=>s+row[name].count,0),
      slowestPercent:summarizeTail(tails[name],probe.config.limit)}
  }
  return {summary,sides,rows}
}

export function diagnoseFiles(comparison,probe){
  const engine=comparison.config.engine
  const release=verifyComparison(comparison,engine,'shop')
  assert.equal(comparison.node,comparison.machine.node)
  assert.equal(comparison.target,comparison.machine.os+'-'+comparison.machine.arch)
  assert.match(comparison.machine.commit,/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
  const {A,B}=comparison.builds
  assert.match(A.executable,/^[a-f0-9]{64}$/)
  assert.match(B.executable,/^[a-f0-9]{64}$/)
  assert.notEqual(A.executable,B.executable)
  assert.equal(B.host,B.runtime.hostSha256)
  assert.deepEqual(B.runtime,comparison.runtime)
  assert.deepEqual(probe.config,{...comparison.config,probe:'files'})
  for(const field of ['machine','node','target','runtime'])assert.deepEqual(probe[field],comparison[field],field)
  const identity=({buildMs,regularBuildMs,...build})=>build
  for(const k of ['A','B'])assert.deepEqual(identity(probe.builds[k]),identity(comparison.builds[k]),k)
  const diagnostic=verifyFileWorkload(probe)
  const a=launches(comparison),b=launches(probe)
  assert.ok(a.finish<=b.start||b.finish<=a.start,'Overlapping comparisons')
  const results={}
  for(const mode of files){
    const {summary,sides,rows}=compareFiles(probe,mode)
    for(const p of [50,95,99])assert.deepEqual(summary['scheduled/p'+p],diagnostic.workPairs[mode+'/p'+p])
    results[mode]={release:release.workPairs[mode+'/p99'],summary,sides,rows}
  }
  return {qualifies:false,engine,commit:probe.machine.commit,releaseBlocks:release.consistent,
    originalTotals:release.totals,probeTotals:diagnostic.totals,...results}
}

if(import.meta.main){
  const {values:{comparison,probe,output}}=parseArgs({options:{
    comparison:{type:'string'},probe:{type:'string'},output:{type:'string'}
  }})
  assert.ok(comparison&&probe&&output,'Use --comparison <shop.json> --probe <files.json> --output <report.json>')
  const report=diagnoseFiles(json(comparison),json(probe))
  report.inputs={comparison:digest(comparison),probe:digest(probe)}
  writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  for(const mode of files){
    const {release,summary,sides}=report[mode]
    console.log(mode,'original p99 change',release.deltaPct+'%')
    for(const key of ['scheduled/p99','delay/p99','service/p99']){
      const {previous,candidate,deltaPct}=summary[key]
      console.log(' ',key,previous,'to',candidate,'ms',deltaPct+'%')
    }
    for(const k of ['A','B'])console.log(' ',k,'slowest 1%',sides[k].slowestPercent)
  }
  console.log('Original release regressions',JSON.stringify(report.releaseBlocks))
  console.log('Diagnostic only. All original release decisions still apply.')
}
