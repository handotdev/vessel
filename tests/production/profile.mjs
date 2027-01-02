// Compare handler time with the latency of the very same requests. The
// private page checks and the full account and shop model stay active.
import assert from 'node:assert/strict'
import { now, percentile, round } from './measure.mjs'
import { publicReads } from './public.mjs'
import { workload } from './workload.mjs'

function series(samples){
  return Object.fromEntries([50,95,99].map(p=>['p'+p,round(percentile(samples,p))]))
}

function summarize(rows){
  const values={count:rows.length}
  for(const key of ['roundTrip','handler','outside','modules','load','render','ingress','routing','sinceSignedMs']){
    const times=rows.map(row=>row[key]).filter(Number.isFinite)
    if(times.length)values[key]={count:times.length,...series(times)}
  }
  return values
}

// Compare the same scheduled positions on both builds. The prior signed
// request may be either HTML or data. Its dispatch time does not tell us
// when the server finished, or which CPU the next request used.
function publicGaps(readings,profile){
  const ordered=Object.values(readings).flat().sort((a,b)=>a.index-b.index)
  for(const [index,row] of ordered.entries()){
    if(!index){row.gap='first';continue}
    const prior=ordered[index-1]
    const gap=row.index-prior.index-1
    row.gap=gap===0?'adjacent':gap<4?'oneToThree':gap<8?'fourToSeven':'eightOrMore'
    row.sinceSignedMs=row.begin-prior.begin
    assert.ok(gap>=0&&row.sinceSignedMs>=0)
  }
  for(const [mode,rows] of Object.entries(readings)){
    const groups=Object.groupBy(rows,row=>row.gap)
    profile[mode].byPublicGap=Object.fromEntries(Object.entries(groups).map(([key,group])=>[key,summarize(group)]))
  }
}

function observeReads(front,readings,skip,select,varied=false){
  let issued=0
  const observe={stats:front.stats,async send(path,options){
    const index=issued++
    const mode=index>=skip&&select(path,options)
    const begin=now()
    const reply=await front.send(path,options)
    const ms=now()-begin
    if(mode){
      const header=reply.headers['server-timing']
      assert.ok(header,'No worker timings for '+mode)
      const {handler,modules,load,render,ingress,routing}=Object.fromEntries(
        [...header.matchAll(/(?:^|,\s*)(handler|modules|load|render|ingress|routing);dur=([.\d]+)/g)]
          .map(([,key,value])=>[key,Number(value)]))
      assert.ok(Number.isFinite(handler)&&handler>=0)
      // The residual also includes both network hops, client scheduling,
      // header parsing and body transfer. It cannot identify a specific cause.
      readings[mode].push({index,begin,roundTrip:ms,handler,outside:ms-handler,modules,load,render,ingress,routing})
    }
    return reply
  }}
  function summarizeRun(result){
    assert.equal(result.verified+result.setup,issued)
    const profile={}
    for(const [mode,rows] of Object.entries(readings)){
      assert.ok(rows.length>0)
      // A fast path changes how often the renderer runs. Distinguish
      // early and late live requests, even with out-of-order completions.
      rows.sort((a,b)=>a.index-b.index)
      const quarter=Math.max(1,Math.floor(rows.length/4))
      const slow=[...rows].sort((a,b)=>b.roundTrip-a.roundTrip).slice(0,Math.ceil(rows.length*.01))
      profile[mode]={...summarize(rows),first:summarize(rows.slice(0,quarter)),last:summarize(rows.slice(-quarter)),
        slowestPercent:summarize(slow)}
    }
    if(varied)publicGaps(readings,profile)
    return {...result,profile}
  }
  return {observe,wrap:source=>({next:source.next,inspect:source.inspect,verify:()=>summarizeRun(source.verify())})}
}

export function profiledReads(lab,front,server,users,probe,skip,signedInterval){
  const {observe,wrap}=observeReads(front,{privateHtml:[],privateData:[]},skip,
    (_,options)=>options.headers.cookie&&(options.headers.accept==='text/html'?'privateHtml':'privateData'),probe==='varied')
  return wrap(publicReads(lab,observe,server,users,{dataFirst:probe==='data-first',live:probe==='all-live',
    files:probe==='file-gaps',varied:probe==='varied',signedInterval,
    dynamic:probe==='dynamic'||(probe==='opt-in'&&server.build.name==='A')}))
}

export async function profiledAccount(lab,front,store,users,skip,rate,limit){
  // Each synthetic visitor opens a private shelf before warmup.
  const {observe,wrap}=observeReads(front,{accountHtml:[],accountData:[]},users+skip,
    (path,options)=>path==='/account'&&!options.form&&(options.headers.accept==='text/html'?'accountHtml':'accountData'))
  return wrap(await workload(lab,observe,store,users,rate,limit))
}

// Install on the timed window alone, before the first arrival. The existing
// timing checks run first. Store only the selected file positions, in integer
// microseconds. Completion order need not agree with scheduled order.
export function observeFiles(tails){
  const samples={publicFile:[],browserAsset:[]}
  const record=tails.record
  tails.record=(index,stage,active,reply,delay,service)=>{
    record(index,stage,active,reply,delay,service)
    if(reply.mode==='publicFile'||reply.mode==='browserAsset'){
      samples[reply.mode].push([index,active,Math.round(delay*1000),
        Math.round(service*1000),Math.round((delay+service)*1000)])
    }
  }
  return samples
}
