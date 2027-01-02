import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { arch, cpus, platform, release } from 'node:os'
import { join } from 'node:path'
import { createHistogram } from 'node:perf_hooks'
import { Worker } from 'node:worker_threads'
import { prepareMeter, snapshot } from '../../bench/system.mjs'
import { checkElapsed, now, stamp } from './clock.mjs'

export { now, series as latencySeries }
// Preserve equality after a JSON round trip for small negative deltas.
export const round=n=>Math.round(n*1000)/1000 + 0
export const percentile=(numbers,p)=>[...numbers].sort((a,b)=>a-b)[Math.max(0,Math.ceil(numbers.length*p/100)-1)]
export const median=numbers=>{
  assert.ok(numbers.length)
  const sorted=[...numbers].sort((a,b)=>a-b)
  return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2
}

// The recovery p95 samples 20 requests. A pause can move just beyond
// that boundary without making the first 40 requests faster overall.
export function readerWindows(early,later){
  assert.equal(early.length,20)
  assert.equal(later.length,500)
  const all=early.concat(later)
  assert(all.every(n=>Number.isFinite(n)&&n>=0))
  const sum=values=>round(values.reduce((s,x)=>s+x,0))
  return {
    next20Max:Math.max(...later.slice(0,20)),first40Ms:sum(all.slice(0,40)),
    allP95:percentile(all,95),allP99:percentile(all,99),allMs:sum(all)
  }
}

export function meter(home,revision){
  const output=join(home,'meter')
  const method=prepareMeter(output)
  const sample=(server,split=false)=>{
    const {processes,cpuMs,rssMiB,fds}=snapshot(server.pid,output)
    assert.ok(fds!==null && fds>0 && rssMiB>0)
    assert.ok(processes.length>=(server.engine==='blood'?2:1))
    const totals={pids:processes.map(row=>row[0]).sort((a,b)=>a-b),cpuMs,rssMiB,fds}
    if(split===true){
      assert.equal(processes[0][0],server.pid)
      totals.byProcess=processes.map(row=>[row[0],row[3]])
    }
    return totals
  }
  const machine={method,os:platform(),arch:arch(),release:release(),cpu:cpus()[0].model,cores:cpus().length,
    node:process.version,commit:revision??execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()}
  return {machine,sample}
}

export function workerStats(server){
  const path=server.prefix+'.metrics'
  if(!existsSync(path))return null
  const rows=readFileSync(path,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line))
  if(!rows.length)return null
  const high=key=>Math.max(...rows.map(row=>row[key]))
  const last=rows.at(-1)
  // Published hosts may predate the cooperative writer. Never invent a
  // zero for a missing counter, or accept a partial sequence of samples.
  const extra={}
  if(rows.some(row=>Object.hasOwn(row,'dbWriteDeferrals'))){
    for(const row of rows)assert.ok(Number.isSafeInteger(row.dbWriteDeferrals)&&row.dbWriteDeferrals>=0)
    extra.dbWriteDeferrals=high('dbWriteDeferrals')
  }
  return {...extra,samples:rows.length,queuePeak:high('queuePeak'),activePeak:high('active'),heapPeak:high('heap'),
    final:{heap:last.heap,queued:last.queue,active:last.active,bytes:last.uploadBytes+last.inputBytes+last.responseBytes},
    errors:high('errors'),timeouts:high('timeouts'),faults:high('faults'),dbBusy:high('dbBusy'),refused:high('capacityRefusals')}
}

function series(){
  const h=createHistogram({lowest:1,highest:120000000,figures:3})
  return {
    record(ms){h.record(Math.max(1,Math.round(ms*1000)))},
    read(){
      assert.equal(h.exceeds,0)
      assert.ok(h.count)
      return {count:h.count,p50:h.percentile(50)/1000,p95:h.percentile(95)/1000,
        p99:h.percentile(99)/1000,p999:h.percentile(99.9)/1000,p9999:h.percentile(99.99)/1000,
        max:h.max/1000,mean:round(h.mean/1000)}
    }
  }
}

// Only keep named framework durations, never the raw field or labels
// supplied by the application.
export function addTimings(sample,timing){
  if(!timing)return
  for(const [,key,value] of timing.matchAll(/(?:^|,\s*)(handler|load|modules|render|ingress|routing);dur=(\d+(?:\.\d+)?)(?=\s*(?:,|$))/g)){
    if(Number.isFinite(Number(value)))sample[key]=Number(value)
  }
}

// Keep the three longest requests and bounded diagnostics for each
// workload class. Dispatch phase and responding server are independent.
// Only inspect the timing header on a new maximum or a slow reply.
// Never save request data, header text or application timing labels.
export function tailTimings(){
  const phases={},longest={},stalls={}
  let stage={rotation:0,phase:'original'},max=0,late=0,slow=0
  return {
    receipt:{phases,longest,slow:stalls},
    get stage(){return stage},
    mark(rotation,phase){stage={rotation,phase}},
    record(index,origin,active,reply,delay,service){
      const bucket=phases[origin.phase]??={count:0,ms10:0,ms50:0,ms100:0,ms500:0}
      const scheduled=delay+service
      bucket.count++
      if(scheduled>=10)bucket.ms10++
      if(scheduled>=50)bucket.ms50++
      if(scheduled>=100)bucket.ms100++
      if(scheduled>=500)bucket.ms500++
      if(service<10&&scheduled<=max&&delay<=late&&service<=slow)return
      const {mode,instance,status,timing}=reply
      const sample={...origin,index,active,mode,instance,status,scheduled:round(scheduled),
        delay:round(delay),service:round(service)}
      addTimings(sample,timing)
      if(service>=10){
        const group=stalls[mode]??={count:0}
        group.count++
        if(sample.handler>(group.maxHandler?.handler??-1))group.maxHandler=sample
        if(sample.ingress>(group.maxIngress?.ingress??-1))group.maxIngress=sample
      }
      if(scheduled>max){max=scheduled;longest.scheduled=sample}
      if(service>slow){slow=service;longest.service=sample}
      if(delay>late){late=delay;longest.delay=sample}
    }
  }
}

// Create this recorder only when the queue has already failed. Each
// outstanding dispatch still holds its original index and admission time.
function occupiedSlots(active, waiting) {
  const at=now(), rows=[]
  const modes=new Set(['shopForm','nativeForm','enhancedForm','invalidForm','saved','identity','health',
    'homeData','detail','browserAsset','publicFile','accountHtml','accountData','shopHtml',
    'privateHtml','privateData','publicHtml','publicData','reserve'])
  const instances=new Set(['A-blood','B-blood','A-standalone','B-standalone','assets'])
  return {
    settle(index,admitted,end,reply){
      if(rows.length===64)return
      const row={index,ageMs:round(at-admitted),settledMs:round(end-at),verified:!!reply}
      rows.push(row)
      if(!reply)return
      // Restrict diagnostics to known labels and numeric timings. Never
      // allow an optional header or a late exception to mask the stop.
      try{
        const {mode,instance,status,resumedAt}=reply
        if(modes.has(mode))row.mode=mode
        if(instances.has(instance))row.instance=instance
        if(Number.isInteger(status)&&status>=100&&status<=599)row.status=status
        if(Number.isFinite(resumedAt))row.resumedMs=round(resumedAt-at)
        const {timing}=reply
        if(typeof timing==='string')addTimings(row,timing)
      }catch{row.incompleteMetadata=true}
    },
    report(){
      return {active,waiting,omitted:active-rows.length,rows:rows.sort((a,b)=>a.index-b.index)}
    }
  }
}

// The total includes every arrival, even when the driver is late. Separate
// the time spent waiting for a driver slot from actual dispatch to completion.
export async function paced({rate,total,limit=64,send,tick,tails,reconcile,inspect}){
  for(const n of [rate,total,limit])assert.ok(Number.isSafeInteger(n)&&n>0)
  const scheduled=series(),service=series(),delay=series(),groups=new Map(),statuses={}
  const clock=new Worker(new URL('./arrivals.mjs',import.meta.url),{workerData:{rate,total}})
  const arrivalClock={ticks:0,largestBatch:0,lagMs:0,at:0,active:0,waiting:0}
  const sessionWait={count:0,totalMs:0,maxMs:0}
  let overdueVisits=0,backlog
  let start,wall,startSpan,issued=0,due=0,active=0,completed=0,peak=0,queuePeak=0,lastError,previousDue
  let resolve
  const settled=new Promise(done=>{resolve=done})
  function fail(error){
    lastError??=error
    if(!active)resolve()
  }
  async function dispatch(n){
    const at=start+(n+1)*1000/rate
    const admitted=now()
    let verified,end
    active++
    peak=Math.max(peak,active)
    try{
      const stage=tails?.stage,concurrency=active
      const result=await send(n)
      end=now()
      // Account for a visit waiting on an earlier reply as dispatch
      // delay. The slot stays occupied and the original deadline stands.
      const sent=result.resumedAt??admitted
      if(result.resumedAt!==undefined){
        assert.ok(admitted<=sent&&sent<=end)
        const wait=sent-admitted
        sessionWait.count++
        sessionWait.totalMs+=wait
        sessionWait.maxMs=Math.max(sessionWait.maxMs,wait)
      }
      const {status,mode}=result
      tails?.record(n,stage,concurrency,result,sent-at,end-sent)
      if(!groups.has(mode))groups.set(mode,series())
      groups.get(mode).record(end-at)
      delay.record(sent-at)
      scheduled.record(end-at)
      service.record(end-sent)
      statuses[status]=(statuses[status]??0)+1
      completed++
      verified=result
      // send() already verified the reply. Retain its timing and status
      // so the store can reconcile the write even when the visit was late.
      if(sent-admitted>2000){
        overdueVisits++
        assert.fail('A previous visit blocked dispatch for over two seconds')
      }
    }catch(error){fail(error)}
    finally{
      if(backlog)backlog.settle(n,admitted,end??now(),verified)
      active--
      if((completed===total||lastError)&&!active)resolve()
      else if(!lastError && issued<due)dispatch(issued++)
    }
  }
  clock.on('error',fail)
  const stopped=new Promise(finished=>clock.on('exit',code=>{
    if(code||due!==total)fail(Error('Arrival clock ended early at '+due+' with code '+code))
    finished()
  }))
  clock.on('message',value=>{
    if(lastError)return
    if(typeof value==='object'){
      start=value.start
      wall=value.wall
      startSpan=value.span
      return
    }
    // Distinguish late ticks from a full set of client slots. A tick can
    // cover multiple arrivals. Measure its age at the newest due time,
    // before running callbacks or issuing any of that batch.
    const age=now()-(start+value*1000/rate)
    arrivalClock.ticks++
    arrivalClock.largestBatch=Math.max(arrivalClock.largestBatch,value-due)
    if(!arrivalClock.at||age>arrivalClock.lagMs){
      arrivalClock.lagMs=Math.max(0,age)
      arrivalClock.at=value
      arrivalClock.active=active
      arrivalClock.waiting=due-issued
    }
    // A suspended clock can jump from a healthy schedule to minutes
    // of missed arrivals in one message. Abort before dispatching any
    // part of that burst. A backlog with regular ticks still fails below.
    if(value-due>rate*2){
      previousDue=due
      due=value
      queuePeak=Math.max(queuePeak,due-issued)
      return fail(Error('Arrival clock skipped over two seconds'))
    }
    due=value
    try{
      tick?.(due)
      while(issued<due && active<limit && !lastError)dispatch(issued++)
      queuePeak=Math.max(queuePeak,due-issued)
      if(due-issued>rate*2){
        if(!lastError)backlog=occupiedSlots(active,due-issued)
        fail(Error('Backlog exceeded two seconds at '+due))
      }
    }catch(error){fail(error)}
  })
  await settled
  let end
  try{end=stamp()}catch(error){
    lastError??=error
    end={at:now()}
  }
  const elapsedMs=end.at-start,wallMs=end.wall===undefined?undefined:end.wall-wall
  if(lastError)await clock.terminate()
  await stopped
  arrivalClock.lagMs=round(arrivalClock.lagMs)
  sessionWait.totalMs=round(sessionWait.totalMs)
  sessionWait.maxMs=round(sessionWait.maxMs)
  // A rejected closing sample still needs the same accounting as an
  // interrupted batch, even when every response was acknowledged.
  let samplingMs
  if(!lastError){
    try{
      assert.equal(issued,total)
      assert.equal(completed,total)
      samplingMs=[round(startSpan),round(end.span)]
      checkElapsed(elapsedMs,wallMs,{start:new Date(wall).toISOString(),samplingMs,rate,total,issued,completed,statuses})
      assert.ok(elapsedMs>=total*1000/rate-0.05)
    }catch(error){lastError=error}
  }
  if(lastError){
    // Reconcile the entire issued prefix, including any warmup. A delayed
    // response might have committed. Never replay to find out. A successful
    // reconciliation cannot turn a stopped measurement into a pass.
    let reconciliation
    if(inspect&&completed!==issued){
      // All network calls have settled. Store evidence explains a missing
      // acknowledgement but cannot satisfy the independent client checks.
      try{console.error('Unverified workload',JSON.stringify(inspect()))}
      catch{console.error('Store evidence for unverified requests unavailable')}
    }
    if(reconcile&&completed===issued){
      try{
        const c=reconcile()
        assert.equal(c.verified+c.setup,c.proxy.completed)
        assert.equal(c.submitted,c.proxy.forwardedPosts)
        assert.equal(c.submitted,c.executions??0)
        const invalid=c.statuses[422]??0
        assert.equal(c.journal+c.shopEffects+invalid,c.submitted)
        console.error('Reconciled partial workload',JSON.stringify({
          verified:c.verified,setup:c.setup,proxy:c.proxy.completed,submitted:c.submitted,
          forwarded:c.proxy.forwardedPosts,executions:c.executions??0,shopEffects:c.shopEffects,journal:c.journal,invalid
        }))
        reconciliation='verified'
      }catch{
        reconciliation='failed'
        console.error('Cannot reconcile all issued requests. Investigate this run before continuing.')
      }
    }
    console.error('Stopped arrivals',JSON.stringify({rate,total,previousDue,due,issued,completed,unverified:issued-completed,
      peak,queuePeak,statuses,overdueVisits,reconciliation}))
    if(backlog)console.error('Occupied slots',JSON.stringify(backlog.report()))
    // Late completions still help explain a failure. Keep these measurements
    // separate from the single-use restart record and every successful run.
    if(completed){
      try{
        console.error('Partial durations',JSON.stringify({start:new Date(wall).toISOString(),elapsedMs:round(elapsedMs),wallMs,arrivalClock,sessionWait,tails:tails?.receipt,
          scheduled:scheduled.read(),service:service.read(),delay:delay.read()}))
      }catch{console.error('Partial durations unavailable')}
    }
    throw lastError
  }
  return {start:new Date(wall).toISOString(),rate,total,limit,peak,queuePeak,arrivalClock,sessionWait,wallMs,samplingMs,elapsedMs:round(elapsedMs),
    rps:round(completed*1000/elapsedMs),statuses,scheduled:scheduled.read(),service:service.read(),delay:delay.read(),
    ...(tails&&{tails:tails.receipt}),byWork:Object.fromEntries([...groups].map(([key,row])=>[key,row.read()]))}
}
