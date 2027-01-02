// A successful replay checks each report on its own. It cannot tell whether
// the machine was driving another part of the same comparison at the time.
// Use wall time across processes. Each driver checks its own monotonic clock.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

function trace(file,expected) {
  const bytes=readFileSync(file)
  assert.equal(createHash('sha256').update(bytes).digest('hex'),expected,'Different trace '+file)
  return JSON.parse(bytes)
}

function paired(rows,read) {
  for(const pair of rows)for(const side of pair.order)read(pair[side],pair)
}

function intervals() {
  const all=[]
  function record(name) {
    const rows=[]
    function put(start,end){
      assert(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start<end,'Invalid interval for '+name)
      if(rows.length)assert(rows.at(-1).end<=start,'Overlapping or reversed timings within '+name)
      const row={name,start,end}
      rows.push(row)
      all.push(row)
    }
    function paced({start,wallMs}){
      const begin=Date.parse(start)
      put(begin,begin+wallMs)
    }
    return { put, paced }
  }
  function review(){
    assert(all.length,'No measurement intervals')
    const sorted=all.slice().sort((a,b)=>a.start-b.start)
    for(let i=1;i<sorted.length;i++){
      const a=sorted[i-1],b=sorted[i]
      assert(a.end<=b.start,'Overlapping measurements in '+a.name+' and '+b.name+' at '+new Date(b.start).toISOString())
    }
    return all.length
  }
  return {record,review}
}

// The paths are fixed by the drivers. Do not accept filenames from a report.
// Cover measured activity, including the first visit and warmup. Unrecorded setup, idle time
// and unrelated work outside these reports still require a quiet test machine.
export function verifyWindows({rollout,series,store},reports) {
  const {proof,mixed,live,storefront,postgres,retention,forms}=reports
  const {record,review}=intervals()
  const raw=k=>trace(join(rollout,'mixed','final-'+k+'.json'),mixed.receipts[k].sha256)
  function requests(name,result,shop=true){
    const {paced}=record(name)
    function run(row){
      if(shop){
        assert(row.checks?.opening,'Missing first visit for '+name)
        paced(row.checks.opening)
      }
      paced(row.warmup)
      paced(row.measured)
    }
    if(result.pairs)paired(result.pairs,run)
    else run(result)
  }
  requests('live',trace(join(rollout,'live.json'),proof.comparison).result,false)
  const overload=record('overload')
  for(const row of raw('overload').cases)overload.put(Date.parse(row.start),Date.parse(row.finish))
  const builds=record('builds')
  paired(raw('builds').pairs,(row,pair)=>{
    for(const name of pair.commands)builds.put(Date.parse(row[name].start),Date.parse(row[name].finish))
  })
  for(const k of ['blood-shop','standalone-shop','blood-public','standalone-public',
    'soak-blood','soak-standalone','upgrade-blood-standalone','upgrade-standalone-blood']){
    requests(k,raw(k).result,!k.endsWith('-public'))
  }
  for(const k of ['soak-upgrade','soak-rollback']){
    const {sha256}=live.reports.find(r=>r.key===k)
    requests('live-'+k,trace(join(series,k+'.json'),sha256).trial.result)
  }
  const shop=record('storefront')
  for(const k of ['layout','page','blood','standalone']){
    const r=trace(join(store,k+'.json'),storefront.inputs.traces[k])
    if(r.interval)shop.put(Date.parse(r.interval.start),Date.parse(r.interval.finish))
    else for(const run of r.runs)shop.put(run.samples[0].wall,run.samples.at(-1).wall)
  }
  const database=record('postgres')
  paired(postgres.pairs,row=>{
    for(const k of ['warmup','save','duplicate'])database.paced(row[k].timing)
  })
  const pool=record('postgres-retention')
  for(const w of retention.windows)for(const row of [w.warmup,...w.rows])pool.paced(row.timing)
  if(forms){
    const cart=record('forms')
    for(const group of forms.groups)paired(group.pairs,row=>cart.put(row.start.wall,row.stop.wall))
  }
  return review()
}
