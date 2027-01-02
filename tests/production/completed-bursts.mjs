// Extra checks on the same raw trace reviewed by beta.mjs. A quick 503
// contributes to the existing burst rate, but does not serve the caller.
import assert from 'node:assert/strict'
import { paired } from './compare.mjs'
import { percentile } from './measure.mjs'
import { recoveryRounds } from './overload-audit.mjs'

function completed({burst,status,trafficMs,atCapacity,recovered,name}){
  assert.equal(burst.length,288)
  assert(Number.isFinite(trafficMs)&&trafficMs>0)
  const ok=[],counts={}
  for(const sample of burst){
    assert([200,502,503].includes(sample.status))
    assert(Number.isFinite(sample.ms)&&sample.ms>0&&sample.ms<=trafficMs+.001)
    counts[sample.status]=(counts[sample.status]??0)+1
    if(sample.status===200)ok.push(sample.ms)
  }
  assert.deepEqual(counts,status)
  assert(ok.length>0&&ok.length<=256&&counts[503]>0)
  if(name==='B')assert(!counts[502])
  const cpu=recovered.cpuMs-atCapacity.cpuMs
  assert(Number.isFinite(cpu)&&cpu>0)
  // Charge the entire burst, including the cost of rejecting requests.
  return {count:ok.length,metrics:{
    rps:1000*ok.length/trafficMs,cpuUs:1000*cpu/ok.length,
    p50:percentile(ok,50),p95:percentile(ok,95),p99:percentile(ok,99)
  }}
}

export function completedBursts({rounds,cases}){
  assert(Number.isSafeInteger(rounds)&&rounds>=recoveryRounds&&rounds%4===0)
  assert.equal(cases.length,rounds*4)
  const groups={blood:[],standalone:[]}
  for(let i=0;i<rounds;i++){
    const order=i%2?'BA':'AB'
    const engines=Object.keys(groups)
    if(i%4>=2)engines.reverse()
    let index=i*4
    for(const engine of engines){
      const pair={order}
      for(const name of order){
        const row=cases[index++]
        assert.equal(row.name,name)
        assert.equal(row.engine,engine)
        pair[name]=completed(row)
      }
      groups[engine].push(pair)
    }
  }
  return Object.fromEntries(Object.entries(groups).map(([engine,pairs])=>{
    // As with throughput, more completed reads is better. The offered
    // count is fixed, so this comparison also measures the success rate.
    const delivered=row=>({metrics:{rps:row.count}})
    const {rps:count}=paired(pairs.map(({order,A,B})=>({order,A:delivered(A),B:delivered(B)})))
    return [engine,{...paired(pairs),count}]
  }))
}

export function includeCompleted(decisions,results){
  for(const [scope,decision] of Object.entries(decisions)){
    const metrics=results[scope==='default'?'blood':'standalone']
    for(const [key,metric] of Object.entries(metrics)){
      if(metric.investigate)(metric.consistent?decision.blocked:decision.watch).push('completed/'+key)
    }
    if(decision.blocked.length)decision.beta='blocked'
  }
}
