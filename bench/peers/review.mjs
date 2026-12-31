// Recalculate every latency from the checked raw samples before drawing
// comparisons. Never take a number from an earlier study or mix two runs.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {lstatSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {stagedTree} from './current.mjs'
import {checkClock,checkHost,readHost} from './clock.mjs'

const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const round=n=>Math.round(n*1000)/1000
const scripts={
  'analyze.mjs':'9a0cd8649f55baa839cd7b636cdccf4f84ffa311073e7601c1b1523ec91ce685',
  'worker.mjs':'36cdf31b918873b96fe0969a227e6e0c0b67dffbe0a9f9d9c953f76b2ff16f9b',
  'build.sh':'7ddb2124872960b0df222a6034a273df5137168a3283c5403a3e7012b6db1494'
}

// The input digest is the one printed by stage.mjs, recorded before
// taking traffic. Never import an analyzer supplied by a results folder.
export function checkInputs(input,dir,digest) {
  assert.match(digest,/^[a-f0-9]{64}$/)
  const bytes=readFileSync(join(input,'peers.json'))
  assert.equal(hash(bytes),digest,'Unexpected benchmark inputs')
  assert.deepEqual(readFileSync(join(dir,'inputs.json')),bytes)
  const pins=JSON.parse(bytes)
  assert.equal(pins.files,572)
  assert.equal(stagedTree(input),pins.current.tree,'Staged files changed during the study')
  assert.equal(pins.dependencies,267)
  assert.deepEqual(pins.runner,scripts)
  for(const [name,expected] of Object.entries(scripts)){
    const path=join(input,'bench/launch',name)
    assert(lstatSync(path).isFile())
    assert.equal(hash(readFileSync(path)),expected,name)
  }
  assert.equal(pins.patch,hash(readFileSync(new URL('./launch.patch',import.meta.url))))
  assert.equal(pins.current.patch,hash(readFileSync(new URL('./current.patch',import.meta.url))))
  return pins.current
}

// Use the paired median, not the change between unpaired medians. Preserve
// both halves of the study. A noisy half still appears in the report.
export function loss(pair) {
  if (!pair) return {status:'unmeasured'}
  const {paired,halves,wins,ties}=pair
  assert.equal(halves.length,2)
  assert([paired,...halves].every(Number.isFinite))
  assert([wins,ties].every(n=>Number.isSafeInteger(n)&&n>=0)&&wins+ties<=24)
  // 100 * (1.05 - 1) rounds just above 5. Preserve the exact boundary.
  const over=value=>value < -5-200*Number.EPSILON
  const repeat=over(paired) && halves.every(over)
  return {status:repeat?'regression':over(paired)?'watch':'within budget',
    gain:round(paired),halves:halves.map(round),wins,ties}
}

// A lead in a median alone is easy to overstate. Keep the 7th and
// 18th sorted paired differences and require agreement in both halves.
// This is a descriptive check on this host, not a statistical guarantee.
export function edge(pair) {
  if(!pair)return {direction:'unmeasured'}
  const {gain,wins,ties}=loss(pair)
  const {paired,halves,interval}=pair
  assert.equal(interval.length,2)
  assert(interval.every(Number.isFinite)&&interval[0]<=paired&&paired<=interval[1])
  const direction=interval[0]>0&&halves.every(x=>x>0)?'ahead':
    interval[1]<0&&halves.every(x=>x<0)?'behind':'mixed'
  return {gain,interval:interval.map(round),wins,ties,direction}
}

// Same application and release. Isolate the listener first, then compare
// the two deployable runtimes. A positive gain always favors the first.
export function runtimePairs(entries,comparisons,paced){
  function compare(arm,control){
    const raw=comparisons[arm][control]
    const result={}
    for(const field of paced?['p95','cpu','rss']:['p95','cpu','rss','rate']){
      assert(Object.hasOwn(raw,field),'Missing '+field+' for '+arm+' vs '+control)
      const coarse=field==='cpu'&&[entries[arm],entries[control]].some(e=>e.cpuTicks<10)
      result[field]=edge(coarse?null:raw[field])
    }
    return result
  }
  return {bloodVsNode:compare('vessel','node'),standaloneVsBlood:compare('standalone','vessel')}
}

export function summarize(report,median,pair) {
  const {header,starts,blocks,summary,comparisons}=report
  assert.equal(header.rounds,24,'The pilot cannot qualify performance')
  const compare={},leaders={},regressions=[],watch=[],workloads={},peers={}
  const add=(tag,metric,value)=>{
    const item=loss(value)
    if(item.status==='regression')regressions.push(tag+'/'+metric)
    if(item.status==='watch'||item.status==='unmeasured')watch.push(tag+'/'+metric)
    compare[tag]??={}
    compare[tag][metric]=item
  }
  const first=id=>starts.filter(p=>p.id===id).map(p=>p.firstMs)
  add('startup','firstMs',pair(first('vessel'),first('reference')))
  for(const [tag,entries] of Object.entries(summary)){
    workloads[tag]=Object.fromEntries(header.ids.map(id=>{
      const entry=entries[id]
      return [id,{p95Ms:round(entry.p95),...(tag!=='paced'&&{requestsPerSecond:round(entry.rate)})}]
    }))
    const against=Object.entries(comparisons[tag].vessel.reference)
    for(const [key,value] of against) {
      if(key==='cpu'&&[entries.reference,entries.vessel].some(v=>v.cpuTicks<10)){
        // One tick would be at least 10% of the entire sample.
        add(tag,key,null)
      } else add(tag,key,value)
    }
    const fastest=(key,sign)=>header.ids.toSorted((a,b)=>sign*(entries[a][key]-entries[b][key]))[0]
    const paced=tag==='paced'
    peers[tag]={}
    for(const id of header.ids){
      if(['vessel','reference','node','standalone'].includes(id))continue
      const row=peers[tag][id]={}
      for(const arm of ['vessel','standalone']){
        const {p95,rate}=comparisons[tag][arm][id]
        row[arm]={p95:edge(p95),...(!paced&&{rate:edge(rate)})}
      }
    }
    if(paced){
      const latencies=id=>blocks.filter(b=>b.id===id&&b.tag===tag).map(b=>b.dispatch95)
      add(tag,'dispatch95',pair(latencies('vessel'),latencies('reference')))
    }
    // p95 includes arrival lag on paced runs. Fixed-rate throughput
    // measures what the client sent and cannot rank the servers.
    leaders[tag]={p95:fastest('p95',1),...(!paced&&{rate:fastest('rate',-1)})}
  }
  const processes=Object.fromEntries(header.ids.map(id=>[id,round(median(first(id)))]))
  return {regressions,watch,compare,leaders,firstMs:processes,workloads,peers}
}

// Compare the exact bytes written by the pinned analyzer. Tied costs can
// produce -0 in memory. JSON represents either sign of zero as 0. Reject
// non-finite and missing values before serializing so they cannot disappear.
export function verifyAnalysis(saved,report){
  const json=JSON.stringify(report,(_,value)=>{
    assert(value!==undefined && (typeof value!=='number'||Number.isFinite(value)),
      'Incomplete or invalid measurement')
    return value
  },2)
  assert(saved===json+'\n','The saved analysis differs from the raw trace')
}

// Check wall time against the monotonic timer for each measured block.
// A clock jump can be much shorter than the gap between two server starts.
export function checkBlockClocks(blocks) {
  assert(blocks.length)
  let worst=0
  for(const {at,endedAt,ms} of blocks){
    const wall=Date.parse(endedAt)-Date.parse(at)
    const gap=Math.abs(wall-ms)
    assert(ms>0 && wall>=0 && gap<50,'Wall and monotonic clocks disagree in a benchmark block')
    worst=Math.max(worst,gap)
  }
  return worst
}

// Pilot only: every server exercises the other 97 catalog routes once.
// Count them separately so they never inflate throughput.
export function traffic({header,starts,blocks,total,routeChecks}) {
  assert(['pilot','study'].includes(header.mode))
  assert.equal(starts.length,header.ids.length*header.rounds)
  assert.equal(routeChecks,header.mode==='pilot'?97*header.ids.length:0)
  assert(starts.every(p=>Number.isSafeInteger(p.attempts)&&p.attempts>0))
  assert(blocks.every(b=>Number.isSafeInteger(b.n)&&b.n>0&&Number.isSafeInteger(b.warm)&&b.warm>=0))
  assert.equal(total,blocks.reduce((sum,b)=>sum+b.n,0))
  const warm=blocks.reduce((sum,b)=>sum+b.warm,0)
  // A refused connection delivered no HTTP request.
  const refused=starts.reduce((sum,p)=>sum+p.attempts-1,0)
  const verified=starts.length+routeChecks+warm+total
  assert(Number.isSafeInteger(verified+refused))
  return {startupResponses:starts.length,routeChecks,refused,warm,measured:total,verified,attempts:verified+refused}
}

export async function inspectStudy(input,dir,digest,pilot=false) {
  const pins=checkInputs(input,dir,digest)
  const {analyze,median,pair}=await import(pathToFileURL(join(input,'bench/launch/analyze.mjs')).href)
  const report=await analyze(join(dir,'raw.ndjson'),{pilot})
  const {header,blocks,starts,total,sha256}=report
  assert.equal(header.input,digest)
  verifyAnalysis(readFileSync(join(dir,'linux.json'),'utf8'),report)
  const clocks={gapMs:round(checkClock(report)),driftMs:round(checkHost(readHost(join(dir,'host.ndjson')))),
    maxBlockDifferenceMs:round(checkBlockClocks(blocks))}
  const counts=traffic(report)
  const audit={mode:header.mode,commit:pins.commit,candidate:pins.version,control:pins.control,
    input:digest,raw:sha256,clocks,launches:starts.length,blocks:blocks.length,measured:total,warm:counts.warm,traffic:counts}
  if(pilot)return {report,result:audit}
  const runtimes=Object.fromEntries(Object.entries(report.summary).map(([tag,entries])=>[
    tag,runtimePairs(entries,report.comparisons[tag],tag==='paced')
  ]))
  return {report,result:{...audit,...summarize(report,median,pair),runtimes}}
}

export async function review(input,dir,digest,pilot=false) {
  return (await inspectStudy(input,dir,digest,pilot)).result
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [input,dir,digest,option,...extra]=process.argv.slice(2)
  assert(input&&dir&&digest&&(!option||option==='--pilot')&&!extra.length,
    'Use review.mjs input results input-sha256 [--pilot]')
  const result=await review(resolve(input),resolve(dir),digest,option==='--pilot')
  console.log(JSON.stringify(result,null,2))
  if(result.regressions?.length)process.exitCode=1
}
