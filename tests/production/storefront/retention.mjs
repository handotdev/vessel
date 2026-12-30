// Equal request counts matter for memory. A faster process naturally
// does more work during a fixed time window and can reach a different peak.
import assert from 'node:assert/strict'
import {existsSync,writeFileSync} from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
import {parseArgs} from 'node:util'
import {json} from '../../support.mjs'
import {now,stamp,checkElapsed} from '../clock.mjs'
import {median,meter,round} from '../measure.mjs'
import {prepareStore} from './project.mjs'
import {fixedClients} from './read.mjs'
import {matchBuild,overBudget,regression} from './report.mjs'

const pairs=['AB','BA','BA','AB']
const idle=[250,2000,6000,12000,16000]
const waves=clients=>[200,...Array(5).fill(clients===1?24000:76800/clients)]

function validate({position,engine,clients}) {
  assert(['layout','page'].includes(position))
  assert(['blood','standalone'].includes(engine))
  assert([1,12,48].includes(clients))
}

function compare(runs,key,point) {
  const series=v=>runs.filter(r=>r.version===v).map(r=>r.samples[point][key])
  const a=series('A'),b=series('B')
  const byOrder=(values,pair)=>median(values.filter((_,i)=>pairs[i]===pair))
  const result=regression(key,['AB','BA'].map(p=>byOrder(a,p)),['AB','BA'].map(p=>byOrder(b,p)))
  // A single high control can skew one two-sample average. Three
  // independent losses necessarily include both start orders.
  const count=b.filter((n,i)=>overBudget(key,a[i],n)).length
  return {stats:result.stats,a,b,paired:round(median(b.map((n,i)=>100*(n/a[i]-1)))),
    bothOrders:result.alert,overBudget:count,alert:result.alert||count>=3}
}

export function reviewMemory(report,expected) {
  validate(report)
  const {clients,engine,runs,builds}=report
  for(const version of ['A','B'])matchBuild(builds[version],expected[version],version,engine)
  assert.equal(builds.A.source,builds.B.source)
  assert.notEqual(builds.A.sdk,builds.B.sdk)
  assert.equal(runs.length,pairs.length*2)
  let previous,reads=0,warm=0,slow=0
  const counts=waves(clients)
  for(const [i,{order,version,samples}] of runs.entries()){
    assert.equal(order,pairs[Math.floor(i/2)])
    assert.equal(version,order[i%2])
    assert.equal(samples.length,1+counts.length+idle.length)
    const first=samples[0]
    const end=samples[counts.length]
    assert(engine==='blood'?first.pids.length>=2:first.pids.length===1)
    assert.equal(new Set(first.pids).size,first.pids.length)
    assert(first.pids.every(n=>Number.isSafeInteger(n)&&n>0))
    for(const [k,s] of samples.entries()){
      assert(Number.isFinite(s.at)&&Number.isSafeInteger(s.wall)&&s.span>=0&&s.span<=1)
      assert(Number.isFinite(s.span))
      if(previous)checkElapsed(s.at-previous.at,s.wall-previous.wall,{i,k})
      previous=s
      assert.deepEqual(s.pids,first.pids)
      assert(Number.isSafeInteger(s.fds)&&s.fds>0&&Number.isFinite(s.rssMiB)&&s.rssMiB>0)
      assert(Number.isFinite(s.cpuMs)&&s.cpuMs>=0)
      if(k===0||k>counts.length)assert(!('requests' in s||'totals' in s||'slow' in s))
      if(!k)assert.equal(s.kind,'ready')
      else if(k<=counts.length){
        assert(!('delay' in s))
        assert.equal(s.kind,k===1?'warm':'read')
        assert.equal(s.requests,counts[k-1]*clients)
        assert.deepEqual(s.totals,[5,2,1,1,1].map(n=>n*s.requests/10))
        assert(Number.isSafeInteger(s.slow)&&s.slow>=0&&s.slow<=s.requests)
        if(k===1)warm+=s.requests
        else reads+=s.requests
        slow+=s.slow
      }else{
        const delay=idle[k-counts.length-1]
        assert.equal(s.kind,'idle')
        assert.equal(s.delay,delay)
        assert(s.at-end.at>=delay-2&&s.at-end.at<=delay+1000,'Missing or late idle reading')
      }
    }
  }
  const stats={},alerts=[]
  for(const [phase,index] of [['ready',0],['loaded',counts.length],['settled',counts.length+idle.length]]){
    stats[phase]={}
    for(const key of ['rssMiB','fds']){
      const result=compare(runs,key,index)
      stats[phase][key]=result
      if(result.alert)alerts.push(phase+'/'+key)
    }
  }
  return {reads,warm,slow,stats,alerts}
}

async function trial(server,perf,clients) {
  const lanes=fixedClients(server,clients),samples=[]
  function sample(kind,fields) {
    const counters=perf.sample(server)
    samples.push({kind,...fields,...counters,...stamp()})
  }
  try{
    sample('ready')
    for(const [i,n] of waves(clients).entries())
      sample(i?'read':'warm',await lanes.read(n))
  }finally{lanes.close()}
  const end=samples.at(-1).at
  for(const delay of idle){
    while(now()-end<delay)await wait(Math.max(1,end+delay-now()))
    sample('idle',{delay})
  }
  return samples
}

async function main(){
  const {values:{from,output,check,position='layout',engine='blood',clients='48'}}=parseArgs({options:{
    from:{type:'string'},output:{type:'string'},check:{type:'string'},
    position:{type:'string'},engine:{type:'string'},clients:{type:'string'}
  }})
  assert(from&&!!check!==!!output,'Use --from <SDK> and either --output <new> or --check <saved>')
  const report=check?json(check):{engine,position,clients:Number(clients),runs:[]}
  validate(report)
  if(output)assert(!existsSync(output))
  const lab=prepareStore(from,report.position,[report.engine])
  try{
    const build=v=>lab.builds[v+'-'+report.engine]
    const expected={A:build('A').report,B:build('B').report}
    if(!check){
      const perf=meter(lab.home)
      report.machine=perf.machine
      report.builds=expected
      for(const order of pairs)for(const version of order){
        const server=await build(version).start(lab.path)
        try{
          const samples=await trial(server,perf,report.clients)
          report.runs.push({order,version,samples})
          console.log(order,version,'settled',samples.at(-1).rssMiB,'MiB',samples.at(-1).fds,'fds')
        }finally{await server.stop()}
      }
      report.summary=reviewMemory(report,expected)
      writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
    }
    const result=reviewMemory(report,expected)
    assert.deepEqual(report.summary,result)
    console.log(JSON.stringify(result))
    if(result.alerts.length)process.exitCode=1
  }finally{lab.cleanup()}
}

if(import.meta.main)await main()
