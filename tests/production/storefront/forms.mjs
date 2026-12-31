// Additional evidence for native form saves. The read comparison takes one
// sample of each cart, which has no reversed-order control for write latency.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { digest, json } from '../../support.mjs'
import { checkElapsed, stamp } from '../clock.mjs'
import { paired } from '../compare.mjs'
import { median, meter } from '../measure.mjs'
import { checkPlacement, checkWrites, matchBuild } from './report.mjs'
import { writes } from './write.mjs'

const positions=['layout','page']
const engines=['blood','standalone']
const orders=['AB','BA','BA','AB']
export const formPlan=pilot=>pilot?{pairs:2,posts:8,warmPosts:4}:{pairs:16,posts:400,warmPosts:100}

function costs(trial,engine,config){
  const {windows,before,after,readyMs,start,closing,stop}=trial
  const {posts,extraGets}=checkWrites(trial,config)
  assert(readyMs>0&&Number.isFinite(readyMs))
  assert(readyMs<=trial.warmup.begin-start.at+1,'Impossible ready time')
  assert(closing.at>=windows.at(-1).end&&stop.at>closing.at)
  const first=trial.warmup,last=windows.at(-1)
  assert(start.wall<=Date.parse(first.start)&&closing.wall>=Date.parse(last.finish))
  for(const point of [start,closing,stop]){
    assert(Number.isFinite(point.at)&&Number.isSafeInteger(point.wall)&&point.span>=0&&point.span<=1)
  }
  checkElapsed(first.begin-start.at,Date.parse(first.start)-start.wall,{engine})
  checkElapsed(closing.at-start.at,closing.wall-start.wall,{engine})
  checkElapsed(stop.at-closing.at,stop.wall-closing.wall,{engine})
  for(const point of [before,after]){
    assert(engine==='blood'?point.pids.length>=2:point.pids.length===1)
    assert(point.pids.every(pid=>Number.isSafeInteger(pid)&&pid>0))
    assert.equal(new Set(point.pids).size,point.pids.length)
    assert(Number.isFinite(point.cpuMs)&&point.cpuMs>=0)
    assert(Number.isSafeInteger(point.fds)&&point.fds>0&&Number.isFinite(point.rssMiB)&&point.rssMiB>0)
  }
  assert.deepEqual(before.pids,after.pids)
  const cpu=after.cpuMs-before.cpuMs
  assert(cpu>=0)
  const metrics={readyMs,shutdownMs:stop.at-closing.at}
  for(const key of ['valid','invalid'])for(const metric of ['p50','p95','p99']){
    metrics[key+'/'+metric]=median(windows.map(r=>r[key][metric]))
  }
  return {metrics,cpu,posts,extraGets}
}

// Reconstruct every cost from raw rows, including the version order. A
// pilot or a missing process cannot supply part of a full comparison.
export function reviewForms(report,pilot,expected){
  assert.equal(typeof pilot,'boolean')
  assert.equal(report.pilot,pilot)
  assert(Number.isFinite(report.tickMs)&&report.tickMs>=0)
  const config=formPlan(pilot)
  assert.deepEqual(report.config,config)
  const measured=config.posts*3
  const counts={posts:0,extraGets:0,warm:0,measured:0}
  const result={blood:{},standalone:{}}
  const alerts=[],watch=[]
  let last,k=0
  for(const position of positions)for(const engine of engines){
    const group=report.groups[k++]
    assert.deepEqual([group.position,group.engine],[position,engine])
    for(const key of ['A','B'])matchBuild(group.apps[key],expected[position][key+'-'+engine],key,engine)
    checkPlacement(position,group.apps.A,group.apps.B)
    assert.equal(group.pairs.length,config.pairs)
    const pairs=group.pairs.map((pair,i)=>{
      const order=orders[i%4]
      assert.equal(pair.order,order)
      const out={order}
      for(const key of order){
        const trial=pair[key]
        assert.equal(trial.sdk,group.apps[key].sdk)
        assert.equal(trial.engine,engine)
        if(last){
          assert(trial.start.at>=last.at&&trial.start.wall>=last.wall,'Overlapping processes')
          checkElapsed(trial.start.at-last.at,trial.start.wall-last.wall,{position,engine,i,key})
        }
        const {metrics,cpu,posts,extraGets}=costs(trial,engine,config)
        last=trial.stop
        counts.posts+=posts
        counts.extraGets+=extraGets
        counts.warm+=config.warmPosts
        counts.measured+=measured
        out[key]={metrics,cpu}
      }
      return out
    })
    // On Linux a short process can use fewer than ten scheduler ticks.
    // Never divide by a rounded zero or turn it into a CPU win.
    const enough=pairs.every(p=>[p.A,p.B].every(t=>t.cpu>0&&t.cpu>=10*report.tickMs))
    if(enough){
      for(const pair of pairs)for(const v of [pair.A,pair.B])v.metrics.cpuUs=1000*v.cpu/measured
    }else watch.push({engine,key:position+'/cpu-resolution'})
    const stats=paired(pairs)
    result[engine][position]=stats
    if(!pilot)for(const [name,s] of Object.entries(stats)){
      if(s.investigate)(s.consistent?alerts:watch).push({engine,key:position+'/'+name})
    }
  }
  assert.equal(k,report.groups.length)
  return {result,counts,alerts,watch}
}

async function measure(lab,perf,engine,config){
  const apps={},pairs=[]
  for(const k of ['A','B'])apps[k]=lab.builds[k+'-'+engine].report
  checkPlacement(lab.position,apps.A,apps.B)
  for(let i=0;i<config.pairs;i++){
    const order=orders[i%4],pair={order}
    for(const k of order){
      const start=stamp()
      const server=await lab.builds[k+'-'+engine].start(lab.path)
      try{
        const data=await writes(server,lab.path,config,()=>perf.sample(server))
        pair[k]={...data,start,engine:server.engine,readyMs:server.readyMs,sdk:apps[k].sdk,closing:stamp()}
      }finally{await server.stop()}
      pair[k].stop=stamp()
    }
    pairs.push(pair)
    console.log('Checked cart',lab.position,engine,i+1,order)
  }
  return {position:lab.position,engine,apps,pairs}
}

async function main(){
  const options=Object.fromEntries(['from','checkout','receipt','output','check'].map(k=>[k,{type:'string'}]))
  const {values:v}=parseArgs({options:{...options,pilot:{type:'boolean',default:false}}})
  assert(v.from&&v.checkout&&v.receipt&&!!v.output!==!!v.check,
    'Pass --checkout, --from, --receipt and one of --output or --check')
  const cwd=resolve(v.checkout),file=resolve(v.output??v.check),from=resolve(v.from)
  if(v.output)assert(!existsSync(file))
  const receipt=join(cwd,'.work/npm-release/receipt.json')
  assert.match(v.receipt,/^[0-9a-f]{64}$/)
  const {commit,release}=json(receipt)
  const pins={receipt:v.receipt,commit,previous:digest(from),sdk:release.framework.integrity,
    runner:digest(import.meta.filename),forms:digest(join(import.meta.dirname,'write.mjs'))}
  const verify=()=>{
    assert.equal(digest(receipt),pins.receipt)
    assert.equal(execFileSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8'}).trim(),commit)
    assert.equal(digest(from),pins.previous)
    assert.equal(digest(import.meta.filename),pins.runner)
    assert.equal(digest(join(import.meta.dirname,'write.mjs')),pins.forms)
    assert.equal(execFileSync('git',['status','--porcelain'],{cwd,encoding:'utf8'}),'')
    execFileSync(process.execPath,['.github/scripts/release-receipt.mjs','verify'],{cwd,stdio:'inherit'})
  }
  process.env.RECEIPT_DIGEST=pins.receipt
  process.env.VESSEL_NPM_VERSION=release.version
  process.env.npm_config_offline='true'
  verify()
  const {prepareStore}=await import(pathToFileURL(join(cwd,'tests/production/storefront/project.mjs')))
  const tickMs=process.platform==='linux'?1000/Number(execFileSync('getconf',['CLK_TCK'])):0
  assert(Number.isFinite(tickMs)&&tickMs>=0)
  const pilot=v.pilot
  const config=formPlan(pilot)
  const report=v.check?json(file):{pins,pilot,config,tickMs,groups:[]}
  assert.deepEqual(report.pins,pins)
  assert.equal(report.tickMs,tickMs)
  const expected={}
  for(const position of positions){
    const lab=prepareStore(from,position,engines)
    try{
      const perf=meter(lab.home,commit)
      if(!v.check)report.machine??=perf.machine
      assert.deepEqual(report.machine,perf.machine)
      expected[position]=Object.fromEntries(Object.entries(lab.builds).map(([k,b])=>[k,b.report]))
      for(const engine of engines){
        const b=expected[position]
        assert.equal(b['B-'+engine].sdk,pins.sdk)
        if(!v.check)report.groups.push(await measure({...lab,position},perf,engine,config))
      }
    }finally{lab.cleanup()}
  }
  const result=reviewForms(report,pilot,expected)
  if(v.check)assert.deepEqual(report.summary,result)
  else report.summary=result
  verify()
  if(v.output)writeFileSync(file,JSON.stringify(report)+'\n',{flag:'wx'})
  assert(lstatSync(file).isFile())
  assert.deepEqual(json(file),report)
  console.log(pilot?'Form pilot only':'Form comparison',digest(file),result.counts,result.alerts,result.watch)
  if(result.alerts.length)process.exitCode=1
}
if(import.meta.main){
  try{await main()}catch(error){console.error(error);process.exitCode=2}
}
