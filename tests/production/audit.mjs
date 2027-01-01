// Recompute the release checks from the reports, separately from the live
// assertions. A short pilot, a different package or a missing lane fails.
import assert from 'node:assert/strict'
import { liveOnlyBaseline } from './baseline.mjs'
import { paired, pairedPlan } from './compare.mjs'
import { median, round } from './measure.mjs'

export const engines=['blood','standalone']

// Three shop clicks and a separate validation POST precede the account
// updates. The first account click must commit before its duplicate, even
// when clicking twice would produce the same eventual database state.
export function verifyAccountUpdates(steps,engine,js){
  assert.ok(engines.includes(engine))
  assert.equal(typeof js,'boolean')
  const ok=js?200:303
  assert.deepEqual(steps,[ok,ok,422,422,303].map((status,i)=>({
    browserPosts:4+i,accepted:5+i,forwarded:5+i,executions:5+i,commits:1,
    reply:{status,engine,instance:'A-'+engine},
    attempts:[i===0?1:2,i<2?0:1,1]
  })))
}

const sum=counts=>Object.values(counts).reduce((a,b)=>a+b,0)
const samples=(rows,key)=>rows.map(row=>row[key])

function verifyExecutableCopy(build,target,pages,disabled=false){
  if(!build.runtime.hostSha256){
    assert.equal(build.verified,undefined,'An older SDK cannot supply an offline verification')
    return
  }
  const {version,embeddedId,executableBytes,executable,host,runtime}=build
  assert.ok(Number.isSafeInteger(executableBytes)&&executableBytes>0)
  assert.equal(host,runtime.hostSha256)
  assert.deepEqual(build.verified,{verified:true,target,version,build:embeddedId,bytes:executableBytes,
    sha256:executable,hostSha256:host,runtime:runtime.version,prerendered:pages,prerenderDisabled:disabled})
}

// Check actual cold transfers against the build plan, not just the budget
// printed by the CLI. With scripting disabled Chrome can log two timing
// entries for a blocked preload. Neither may have bytes or an HTTP reply.
export function verifyWire(report,pins){
  const {builds,samples:visits}=report
  const modes={'/':'html','/tempo':'islands','/search':'full'}
  const summary={browser:report.browser,visits:visits.length,requests:0,blocked:0,statuses:{},routes:{}}
  assert.equal(report.target,pins.target)
  assert.ok(report.browser)
  assert.equal(visits.length,24)
  for(const [name,pin] of [['A',pins.previous],['B',pins.current]]){
    const build=builds[name]
    assert.equal(build.version,pin.version)
    assert.equal(build.sdk,pin.framework.integrity)
    assert.deepEqual(build.runtime,pin.runtimes[pins.target])
    assert.equal(build.host,pin.host)
    assert.match(build.js,/^V8 /)
    assert.match(build.executable,/^[a-f0-9]{64}$/)
    assert.match(build.id,/^[a-f0-9]{16}$/)
    assert.match(build.embeddedId,/^[a-f0-9]{16}$/)
    const legacy=name==='A'&&liveOnlyBaseline(build)
    if(legacy)assert.notEqual(build.embeddedId,build.id)
    else assert.equal(build.embeddedId,build.id)
    verifyExecutableCopy(build,pins.target,1)
    assert.deepEqual(Object.keys(build.routes).sort(),Object.keys(modes).sort())
    for(const [path,mode] of Object.entries(modes)){
      const {scripts,raw,bytes,mode:actual}=build.routes[path]
      assert.equal(actual,mode)
      assert.deepEqual(Object.keys(scripts).sort(),Object.keys(raw).sort())
      for(const [file,n] of Object.entries(scripts)){
        assert.match(file,/^\/_bless\/[^/]+\.js$/)
        assert.ok(Number.isSafeInteger(n)&&n>0&&Number.isSafeInteger(raw[file])&&n<=raw[file])
      }
      assert.equal(bytes,sum(scripts))
      assert.equal(bytes===0,mode==='html')
      const route=summary.routes[path]??={mode}
      route[name]={wire:bytes,raw:sum(raw),scripts:Object.keys(scripts).length}
      for(const engine of engines)for(const js of [true,false]){
        const row=visits.find(v=>v.name===name&&v.path===path&&v.js===js&&v.engine===engine)
        assert.ok(row,'Missing direct visit '+[name,engine,path,js].join('/'))
        const cached=path==='/tempo'&&!(engine==='standalone'&&legacy)
        assert.equal(row.cache==='prerender',cached)
        assert.equal(row.requests.length,row.responses.length+row.blocked.length)
        assert.ok(row.requests.every(k=>k==='GET'||k==='POST'))
        assert.ok(row.responses.length&&row.responses.every(code=>code===200||code===303))
        assert.equal(row.requests.filter(method=>method==='POST').length,Number(mode==='html'))
        assert.equal(row.responses.filter(status=>status===303).length,Number(mode==='html'))
        if(js){
          assert.equal(new Set(row.scripts.map(r=>r[0])).size,row.scripts.length)
          assert.deepEqual([...new Set(row.scriptResponses)].sort(),Object.keys(scripts).sort())
        }else assert.deepEqual(row.scriptResponses,[])
        const seen={}
        for(const [file,wire,decoded] of row.scripts){
          assert.ok(Object.hasOwn(scripts,file))
          if(!js){assert.deepEqual([wire,decoded],[0,0]);continue}
          assert.equal(wire,scripts[file])
          assert.equal(decoded,raw[file])
          seen[file]=wire
        }
        for(const file of row.blocked)assert.ok(!js&&Object.hasOwn(scripts,file))
        if(js||mode==='html')assert.deepEqual(seen,scripts)
        summary.requests+=row.requests.length
        summary.blocked+=row.blocked.length
        for(const code of row.responses)summary.statuses[code]=(summary.statuses[code]??0)+1
      }
    }
  }
  for(const [path,{A,B}] of Object.entries(summary.routes)){
    assert.ok(B.wire<=A.wire,'Increased compressed JavaScript on '+path)
    assert.ok(B.raw<=A.raw,'Increased uncompressed JavaScript on '+path)
  }
  return summary
}

export function verifySwitches(cases){
  assert.equal(cases.length,8)
  const total={cases:cases.length,requests:0,probes:0,submissions:0,rejected:0,committed:0,
    favicons:0,clientBlocked:0,statuses:{}}
  for(const a of engines)for(const b of engines)for(const js of [true,false]){
    const row=cases.find(r=>r.engines[0]===a&&r.engines[1]===b&&r.js===js)
    assert.ok(row,'Missing account switch '+[a,b,js].join('/'))
    const p=row.proxy
    assert.deepEqual(row.counters,[3,1,1])
    assert.deepEqual(row.revisions,[0,1])
    const reply=(name,engine,status)=>({path:'/account',instance:name+'-'+engine,engine,status})
    assert.deepEqual(row.upstreamPosts,[reply('B',b,409),reply('A',a,409),reply('B',b,js?200:303)])
    assert.equal(row.readinessRequests,2)
    assert.deepEqual([row.submissions,p.posts,p.forwardedPosts,p.statuses[409],p.statuses[303]??0],[3,3,3,2,js?0:1])
    assert.ok(Number.isSafeInteger(row.clientBlocked)&&row.clientBlocked>=0&&(!js||!row.clientBlocked))
    assert.equal(row.favicons,p.statuses[404]??0)
    assert.equal(row.http2,p.requests)
    assert.equal(p.completed,p.requests)
    assert.equal(sum(p.statuses),p.requests)
    assert.equal(p.forwarded+p.assets,p.requests)
    assert.deepEqual(p.engines,p.routed)
    assert.equal(sum(p.engines),p.forwarded)
    // Both replicas handle the stale form check and two final reads.
    assert.ok(p.engines['A-'+a]>=5&&p.engines['B-'+b]>=5)
    assert.deepEqual([p.incomplete,p.wrongEngine,p.failed],[0,0,0])
    for(const [status,n] of Object.entries(p.statuses)){
      assert.ok(['200','303','304','404','409'].includes(status))
      assert.ok(Number.isSafeInteger(n)&&n>0)
      total.statuses[status]=(total.statuses[status]??0)+n
    }
    total.requests+=p.requests
    total.probes+=row.readinessRequests
    total.submissions+=p.posts
    total.rejected+=p.statuses[409]
    total.committed+=row.counters[2]
    total.favicons+=row.favicons
    total.clientBlocked+=row.clientBlocked
  }
  return total
}

export function verifyBuilds(report,pins,upgrade){
  assert.equal(report.target,pins.target)
  const {A,B}=report.builds
  for(const [build,pin] of [[A,upgrade?pins.previous:pins.current],[B,pins.current]]){
    assert.equal(build.version,pin.version)
    assert.equal(build.sdk,pin.framework.integrity)
    assert.deepEqual(build.runtime,pin.runtimes[pins.target])
    assert.equal(build.host,pin.host)
    assert.match(build.js,/^V8 /)
    assert.match(build.id,/^[a-f0-9]{16}$/)
    assert.match(build.executable,/^[a-f0-9]{64}$/)
    assert.ok(build.jsBytes>0&&build.jsWire>0&&build.jsWire<=build.jsBytes)
    verifyExecutableCopy(build,pins.target,report.config?.mix==='public'?1:0)
  }
  assert.ok(B.jsWire<=A.jsWire,'Extra initial browser bytes in the candidate')
  assert.ok(B.jsBytes<=A.jsBytes,'Extra uncompressed browser bytes in the candidate')
  if(upgrade)assert.notEqual(A.sdk,B.sdk)
  return {a:A.id,b:B.id,executables:[A.executable,B.executable],jsWire:[A.jsWire,B.jsWire],jsBytes:[A.jsBytes,B.jsBytes]}
}

export function timings(period,config,seconds){
  assert.equal(period.total,config.rate*seconds)
  assert.equal(period.rate,config.rate)
  assert.equal(period.limit,config.limit)
  assert.ok(Number.isFinite(Date.parse(period.start)))
  assert.equal(period.samplingMs.length,2)
  assert.ok(period.samplingMs.every(ms=>ms>=0&&ms<=1))
  assert.ok(period.elapsedMs>=seconds*1000-0.05)
  assert.ok(Math.abs(period.wallMs-period.elapsedMs)<Math.max(50,period.elapsedMs*.0001))
  // The driver rounds elapsed milliseconds and throughput independently.
  // Only accept rates attainable in the reported microsecond interval.
  assert.ok(period.rps>=round(period.total*1000/(period.elapsedMs+.0005))&&
    period.rps<=round(period.total*1000/(period.elapsedMs-.0005)))
  assert.equal(sum(period.statuses),period.total)
  assert.equal(Object.values(period.byWork).reduce((n,group)=>n+group.count,0),period.total)
  assert.ok([period.peak,period.queuePeak].every(Number.isSafeInteger))
  assert.ok(period.peak>0&&period.peak<=config.limit)
  assert.ok(period.queuePeak>=0&&period.queuePeak<=config.rate*2)
  assert.ok(period.arrivalClock&&period.sessionWait,'Missing arrival or session timings')
  const {ticks,largestBatch,lagMs,at,active,waiting}=period.arrivalClock
  assert.ok([ticks,largestBatch,at,active,waiting].every(Number.isSafeInteger))
  assert.ok(ticks>=1&&largestBatch>=1&&largestBatch<=config.rate*2)
  assert.ok(ticks*largestBatch>=period.total&&ticks+largestBatch-1<=period.total)
  assert.ok(at>=1&&at<=period.total&&active>=0&&active<=period.peak&&waiting>=0&&waiting<=period.queuePeak)
  assert.ok(active+waiting<at)
  assert.ok(Number.isFinite(lagMs)&&lagMs>=0&&lagMs<=period.delay.max+.002)
  assert.ok(lagMs+at*1000/config.rate<=period.elapsedMs+.002)
  const {count,totalMs,maxMs}=period.sessionWait
  assert.ok(Number.isSafeInteger(count)&&count>=0)
  assert.ok(count<=(config.mix==='shop'?Math.max(0,period.total-config.users):0))
  assert.ok(Number.isFinite(maxMs)&&Number.isFinite(totalMs))
  assert.ok(maxMs>=0&&maxMs<=2000&&maxMs<=period.delay.max+.002)
  assert.ok(totalMs>=maxMs&&totalMs<=(maxMs+.001)*count)
  if(!count)assert.equal(totalMs,0)
  const summaries=[period.service,period.scheduled,period.delay]
  for(const group of summaries)assert.equal(group.count,period.total)
  for(const group of [...summaries,...Object.values(period.byWork)]){
    assert.ok(Number.isSafeInteger(group.count)&&group.count>0)
    assert.ok(group.p50>0&&group.p50<=group.p95&&group.p95<=group.p99)
    assert.ok(group.p99<=group.p999&&group.p999<=group.p9999&&group.p9999<=group.max&&Number.isFinite(group.max))
    assert.ok(group.mean>0&&group.mean<=group.max)
  }
  // Both the wait and the service duration are part of every scheduled
  // duration. Their matching percentiles can never exceed the whole.
  for(const key of ['p50','p95','p99','p999','p9999','max']){
    assert.ok(period.scheduled[key]>=period.delay[key]&&period.scheduled[key]>=period.service[key])
  }
}

// Recheck all samples used in a memory or CPU comparison. A missing or
// invalid value must never suppress a trend warning through NaN.
function verifyResources(engine,rows){
  let prior=0
  for(const row of rows){
    assert.ok(row&&Array.isArray(row.pids))
    assert.ok(row.pids.length>=(engine==='blood'?2:1))
    assert.ok(row.pids.every(pid=>Number.isSafeInteger(pid)&&pid>0))
    assert.equal(new Set(row.pids).size,row.pids.length)
    assert.deepEqual(row.pids,rows[0].pids)
    assert.ok(Number.isFinite(row.cpuMs)&&row.cpuMs>=prior)
    assert.ok(Number.isFinite(row.rssMiB)&&row.rssMiB>0)
    assert.ok(Number.isSafeInteger(row.fds)&&row.fds>0)
    prior=row.cpuMs
  }
}

function inOrder(first,next){
  assert.ok(Date.parse(next.start)>=Date.parse(first.start)+first.wallMs,'Overlapping traffic windows')
}

export function verifyWorker(server,engine){
  assert.ok(server.startupMs>0&&server.readyMs>=server.startupMs&&server.shutdownMs>0)
  if(engine==='blood')return
  const {metrics:m}=server
  assert.ok(m&&m.samples>0&&m.heapPeak>0&&m.queuePeak>=0)
  for(const key of ['errors','timeouts','faults','dbBusy','refused'])assert.equal(m[key],0,key)
  for(const key of ['active','queued','bytes'])assert.equal(m.final[key],0,key)
}

// Verify the scheduled workload from the settings, without trusting the
// driver's success counters. Each successive visit moves forward one mode.
export function scheduledCounts(config,first,length){
  const rotation=['shopForm','accountData','saved','nativeForm','health','accountHtml','publicFile','detail',
    'enhancedForm','identity','shopHtml','invalidForm','browserAsset','homeData','accountData','saved']
  const counts={}
  for(let n=first;n<first+length;n++){
    const visit=Math.floor(n/config.users),person=n%config.users
    const mode=config.mix==='public'
      ? (n%16<14?'public':'private')+(n%2?'Data':'Html')
      : rotation[(7*person+visit)%16]
    counts[mode]=(counts[mode]??0)+1
  }
  return counts
}

function work(result,config,liveOnly=false){
  const {warmup,measured,checks:check}=result
  timings(warmup,config,config.warm)
  timings(measured,config,config.seconds)
  inOrder(warmup,measured)
  const instance=(result.name??'A')+'-'+config.engine
  verifyTails(warmup,config,0,instance)
  verifyTails(measured,config,warmup.total,config.mode==='soak'?undefined:instance)
  verifyWorker(result.server??result.exit,config.engine)
  verifyBatches(check,config,[warmup,measured],instance,liveOnly)
}

// The pressure drill runs multiple measured bursts with both replicas
// online even during the first visits. Reuse the same independent model.
export function verifyBatches(check,config,batches,instance,liveOnly=false){
  const {proxy,counts,verified}=check
  assert.equal(verified,batches.reduce((n,phase)=>n+phase.total,0))
  assert.equal(verified,sum(counts))
  const observed={}
  let offset=0
  for(const phase of batches){
    assert.deepEqual(Object.fromEntries(Object.entries(phase.byWork).map(([key,item])=>[key,item.count])),
      scheduledCounts(config,offset,phase.total),'Changed workload distribution')
    const n=mode=>phase.byWork[mode]?.count??0
    const redirects=n('shopForm')+n('nativeForm'),invalid=n('invalidForm')
    assert.deepEqual(phase.statuses,{200:phase.total-redirects-invalid,...(redirects&&{303:redirects}),...(invalid&&{422:invalid})})
    offset+=phase.total
    for(const [kind,group] of Object.entries(phase.byWork)){
      assert.ok(group.count>0)
      observed[kind]=(observed[kind]??0)+group.count
    }
  }
  assert.deepEqual(counts,observed)
  assert.equal(check.setup,config.mix==='public'?0:config.users)
  assert.equal(proxy.requests,verified+check.setup)
  assert.equal(proxy.completed,proxy.requests)
  assert.ok(Number.isSafeInteger(proxy.peak)&&proxy.peak>0&&proxy.peak<=proxy.forwarded)
  for(const key of ['wrongEngine','failed','incomplete'])assert.equal(proxy[key],0,key)
  assert.deepEqual(proxy.routed,proxy.engines)
  assert.equal(sum(proxy.engines),proxy.forwarded)
  assert.equal(proxy.forwarded+proxy.assets,proxy.requests)
  const statuses={}
  for(const phase of batches){
    for(const [status,n] of Object.entries(phase.statuses))statuses[status]=(statuses[status]??0)+n
  }
  assert.deepEqual(check.statuses,statuses)
  assert.deepEqual(proxy.statuses,{...statuses,200:statuses[200]+check.setup})
  if(config.mix==='public'){
    assert.equal(check.opening,undefined)
    assert.deepEqual(statuses,{200:verified})
    assert.deepEqual([proxy.assets,proxy.posts,proxy.forwardedPosts],[0,0,0])
    assert.equal(check.identities,Math.min(config.users,Math.ceil((verified-14)/16)))
    assert.ok(counts.publicHtml&&counts.publicData&&counts.privateHtml&&counts.privateData)
    assert.equal(check.prerendered+check.live,verified)
    const live=config.engine==='standalone'&&liveOnly
    assert.equal(check.prerendered,live?0:counts.publicHtml+counts.publicData)
    return
  }
  const valid=counts.nativeForm+counts.enhancedForm
  const rate=Math.min(320,config.rate)
  timings(check.opening,{rate,limit:config.limit},config.users/rate)
  inOrder(check.opening,batches[0])
  verifyTails(check.opening,config,0,instance,true)
  assert.deepEqual(check.opening.statuses,{200:config.users})
  assert.deepEqual(check.opening.byWork,{reserve:check.opening.scheduled})
  assert.equal(check.preparedSessions,config.users)
  assert.equal(check.firstSaves,check.shopSessions)
  assert.equal(check.firstSaves,Math.min(counts.shopForm,config.users))
  const submits=valid+counts.invalidForm+counts.shopForm
  assert.equal(proxy.assets,counts.browserAsset)
  if(verified>=16*config.users){
    assert.equal(check.shopSessions,config.users)
    assert.equal(check.identities,config.users)
  }
  assert.equal(check.journal,valid)
  assert.equal(check.shopEffects,counts.shopForm)
  for(const value of [check.submitted,check.forwarded,check.executions,proxy.posts,proxy.forwardedPosts])
    assert.equal(value,submits)
  const redirects=counts.nativeForm+counts.shopForm
  assert.deepEqual(statuses,{200:verified-redirects-counts.invalidForm,303:redirects,422:counts.invalidForm})
  assert.ok(counts.homeData&&counts.accountHtml&&counts.browserAsset&&counts.publicFile&&counts.detail)
}

// Only the short kit runs this exact two-rotation protocol. Keep it
// separate from the release-only minimums and the full memory trend.
export function verifyPilot(report,engine,peer){
  assert.notEqual(engine,peer)
  assert.deepEqual(report.config,{mode:'soak',mix:'shop',rate:80,users:64,seconds:20,warm:2,
    cycles:2,limit:16,cooldown:12,engine,peer})
  verifyTraffic(report,engine,peer)
}

function verifyTails(measured,config,offset,fixed,opening=false){
  assert.ok(measured.tails?.phases&&measured.tails.longest&&measured.tails.slow,'Missing response timings')
  const {phases,longest,slow}=measured.tails
  let total=0,over10=0
  if(fixed)assert.deepEqual(Object.keys(phases),['original'])
  for(const [name,row] of Object.entries(phases)){
    assert.ok(['original','starting','forward','upgraded','rollback','stopping'].includes(name))
    assert.ok(row.count>0)
    let cap=measured.total
    for(const key of ['count','ms10','ms50','ms100','ms500']){
      assert.ok(Number.isSafeInteger(row[key])&&row[key]>=0&&row[key]<=cap)
      cap=row[key]
    }
    total+=row.count
    over10+=row.ms10
  }
  assert.equal(total,measured.total)
  function verifyEvent(event){
    assert.ok(event)
    assert.ok([event.delay,event.service,event.scheduled].every(n=>Number.isFinite(n)&&n>=0))
    assert.ok(Math.abs(event.delay+event.service-event.scheduled)<.002)
    assert.ok(Number.isSafeInteger(event.active)&&event.active>=1&&event.active<=measured.peak)
    assert.ok(Number.isSafeInteger(event.index)&&event.index>=0&&event.index<measured.total)
    assert.ok(Object.hasOwn(phases,event.phase))
    assert.ok(Number.isSafeInteger(event.rotation)&&event.rotation>=0&&event.rotation<=(fixed?0:config.cycles))
    const mode=opening?'reserve':Object.keys(scheduledCounts(config,offset+event.index,1))[0]
    assert.equal(event.mode,mode)
    assert.equal(event.status,mode==='invalidForm'?422:['shopForm','nativeForm'].includes(mode)?303:200)
    if(mode==='browserAsset')assert.equal(event.instance,'assets')
    else if(fixed)assert.equal(event.instance,fixed)
    else assert.ok(['A-'+config.engine,'B-'+config.peer].includes(event.instance))
    for(const field of ['handler','ingress','modules','load','render','routing']){
      if(event[field]!==undefined)assert.ok(Number.isFinite(event[field])&&event[field]>=0)
    }
  }
  for(const key of ['scheduled','service','delay']){
    const h=measured[key],event=longest[key]
    verifyEvent(event)
    // HDR's three significant digits report the top of a bucket. The
    // corresponding sample rounds the individual duration to a microsecond.
    assert.ok(event[key]<=h.max&&h.max-event[key]<=.002*h.max+.002)
  }
  let count=0
  for(const [mode,observed] of Object.entries(slow)){
    assert.ok(Number.isSafeInteger(observed.count)&&observed.count>0&&observed.count<=measured.byWork[mode]?.count)
    count+=observed.count
    for(const [field,event] of [['handler',observed.maxHandler],['ingress',observed.maxIngress]]){
      if(!event)continue
      verifyEvent(event)
      assert.equal(event.mode,mode)
      assert.ok(event[field]>=0&&event.service>=10&&event.service<=longest.service.service)
    }
  }
  assert.ok(count<=over10)
  if(longest.service.service>10)assert.ok(slow[longest.service.mode]?.count>0)
  return measured.tails
}

function verifyTraffic(report,engine,peer){
  const {config,result:r}=report
  assert.ok(engines.includes(engine)&&engines.includes(peer))
  assert.equal(config.mode,'soak')
  assert.equal(config.mix,'shop')
  assert.equal(config.engine,engine)
  assert.equal(config.peer,peer)
  assert.equal(r.engine,engine)
  assert.equal(r.peer,peer)
  assert.equal(r.cycles,config.cycles)
  assert.equal(r.users,config.users)
  assert.equal(r.observations.length,config.cycles)
  assert.equal(r.readinessRequests,config.cycles+1)
  work(r,config)
  const {checks}=r
  assert.equal(checks.identities,config.users)
  assert.equal(checks.shopSessions,config.users)
  verifyResources(engine,[r.before,...r.observations.map(row=>row.stable),r.after,r.retained])
  assert.equal(r.retainedFdDelta,r.retained.fds-r.before.fds)
  assert.equal(r.retainedRssDelta,round(r.retained.rssMiB-r.before.rssMiB))
  const totals=[0,0]
  let cpu=round(r.after.cpuMs-r.before.cpuMs)
  let previousPost=['shopForm','nativeForm','enhancedForm','invalidForm'].reduce((n,mode)=>n+r.warmup.byWork[mode].count,0)
  assert.ok(cpu>0&&r.retained.cpuMs>=r.after.cpuMs)
  for(const [i,row] of r.observations.entries()){
    assert.equal(row.rotation,i+1)
    verifyResources(peer,[row.begin,row.end])
    cpu+=round(row.end.cpuMs-row.begin.cpuMs)
    assert.ok(Number.isSafeInteger(row.pending)&&row.pending>=1&&row.pending<=config.limit)
    assert.ok(Number.isFinite(row.drainMs)&&row.drainMs>0)
    verifyWorker(row.server,peer)
    for(const [phase,want] of Object.entries({original:[true,false],forward:[true,true],upgraded:[false,true],rollback:[true,true]})){
      assert.ok(row[phase].every(n=>Number.isSafeInteger(n)&&n>=0))
      assert.deepEqual(row[phase].map(n=>n>0),want)
      row[phase].forEach((n,k)=>{totals[k]+=n})
    }
    // Round robin starts with the old build on rollout and the new one on rollback.
    assert.ok([0,1].includes(row.forward[0]-row.forward[1]))
    assert.ok([0,1].includes(row.rollback[1]-row.rollback[0]))
    const {instance,path,post,assignment,status}=row.write
    assert.equal(instance,'B-'+peer)
    assert.equal(path,i%2?'/account':'/')
    assert.equal(status,303)
    assert.ok(Number.isSafeInteger(post)&&post>previousPost&&post<=checks.submitted)
    assert.ok(Number.isSafeInteger(assignment)&&assignment>totals[1]-row.rollback[1]&&assignment<=totals[1])
    previousPost=post
  }
  assert.equal(round(cpu),r.timedCpuMs)
  assert.ok(r.tail.every(n=>Number.isSafeInteger(n)&&n>=0))
  assert.deepEqual(r.tail.map(n=>n>0),[true,false])
  assert.equal(sum(totals)+sum(r.tail),r.measured.total-r.measured.byWork.browserAsset.count)
  assert.deepEqual(checks.proxy.engines,{
    ['A-'+engine]:totals[0]+r.tail[0]+r.warmup.total-r.warmup.byWork.browserAsset.count+checks.setup,
    ['B-'+peer]:totals[1]
  })
  assert.ok(r.idleMs>=10900&&r.retained.fds<=r.before.fds+4,'Check retained descriptors')
  assert.equal(r.cpuUsPerRequest,round(1000*r.timedCpuMs/r.measured.total))
}

export function verifySoak(report,engine,peer=engine){
  const {config,result:r}=report
  assert.ok(config.seconds>=3600&&r.measured.total>=1000000,'Incomplete soak')
  assert.ok(config.cycles>=100&&config.users>=10000,'Too few sessions or cycles')
  verifyTraffic(report,engine,peer)
  const {checks}=r
  const history=r.observations.map(o=>o.stable)
  const rss=samples(history,'rssMiB')
  const quarter=Math.floor(history.length/4)
  const second=median(rss.slice(quarter,2*quarter)),last=median(rss.slice(-quarter))
  const drains=samples(r.observations,'drainMs')
  const restarts=samples(r.observations,'server')
  return {
    engine,peer,requests:r.measured.total,warmup:r.warmup.total,setup:checks.setup,probes:r.readinessRequests,cycles:r.observations.length,
    identities:checks.identities,shopSessions:checks.shopSessions,firstSaves:checks.firstSaves,opening:checks.opening,
    seconds:r.measured.elapsedMs/1000,wallMs:r.measured.wallMs,
    verified:checks.verified,statuses:checks.statuses,counts:checks.counts,forms:checks.submitted,forwarded:checks.forwarded,
    executions:checks.executions,accountCommits:checks.journal,shopChanges:checks.shopEffects,engines:checks.proxy.engines,
    rps:r.measured.rps,scheduled:r.measured.scheduled,service:r.measured.service,driverDelay:r.measured.delay,
    tails:r.measured.tails,arrivalClock:r.measured.arrivalClock,
    sessionWait:{warmup:r.warmup.sessionWait,measured:r.measured.sessionWait},
    peakConcurrency:r.measured.peak,peakQueue:r.measured.queuePeak,cpuUsPerRequest:r.cpuUsPerRequest,
    readyMs:round(median(samples(restarts,'readyMs'))),shutdownMs:round(median(samples(restarts,'shutdownMs'))),
    maxDrainMs:Math.max(...drains),withdrawalsInFlight:r.observations.filter(row=>row.pending>0).length,
    idleMs:r.idleMs,rssMiB:{warm:r.before.rssMiB,secondQuarter:round(second),lastQuarter:round(last),
      sampledPeak:Math.max(r.before.rssMiB,...rss,r.after.rssMiB),end:r.after.rssMiB,idle:r.retained.rssMiB},
    fds:{warm:r.before.fds,sampledPeak:Math.max(r.before.fds,...samples(history,'fds'),r.after.fds),end:r.after.fds,idle:r.retained.fds},
    memoryReview:last-second>Math.max(16,second*.15),worker:r.server.metrics
  }
}

export function verifyShortInterval({start,finish,begin,end,samplingMs},elapsedMs,wallMs){
  assert.ok(Number.isFinite(begin)&&Number.isFinite(end)&&end>begin)
  assert.equal(elapsedMs,round(end-begin))
  assert.ok(Number.isSafeInteger(wallMs)&&wallMs>=0)
  assert.ok(typeof start==='string'&&typeof finish==='string')
  assert.equal(wallMs,Date.parse(finish)-Date.parse(start))
  assert.ok(elapsedMs>0&&Math.abs(wallMs-elapsedMs)<50)
  assert.ok(Array.isArray(samplingMs)&&samplingMs.length===2)
  assert.ok(samplingMs.every(span=>Number.isFinite(span)&&span>=0&&span<=1))
}

export function verifyBuildTimings(report){
  const {pairs,summary,builds}=report
  const bytes={}
  let previous=0
  assert.equal(pairs.length,16)
  for(const [i,p] of pairs.entries()){
    assert.equal(p.order,i%2?'BA':'AB')
    assert.deepEqual(p.commands,i%4<2?['regular','standalone']:['standalone','regular'])
    for(const key of p.order){
      const row=p[key],pin=builds[key]
      assert.deepEqual(Object.keys(row.metrics),p.commands.map(command=>command+'Ms'))
      for(const mode of p.commands){
        const ms=row.metrics[mode+'Ms']
        const {begin,end}=row[mode]
        assert.ok(begin>=previous)
        verifyShortInterval(row[mode],ms,row[mode].wall)
        previous=end
        assert.equal(row[mode].id,mode==='regular'?pin.id:pin.embeddedId)
      }
      assert.equal(row.standalone.executable,pin.executable)
      assert.ok(row.standalone.bytes>0)
      bytes[key]??=row.standalone.bytes
      assert.equal(row.standalone.bytes,bytes[key])
    }
  }
  assert.deepEqual(summary,paired(pairs))
  return {pairs:pairs.length,bytes,summary}
}

// Count the Blood listener and all its renderer children separately. A live
// renderer link consumes a descriptor on each side. Check this model only
// against observed counts. Never subtract it from the release cost.
export function publicDescriptors(rows){
  const seen=rows.map(r=>[r.before,r.after,r.retention.retained])
  if(!seen.some(phases=>phases.some(s=>s.byProcess!==undefined)))return
  const observed=[]
  for(const [i,phases] of seen.entries()){
    const {connections}=rows[i].retention
    assert.equal(connections.used,0)
    const sockets=connections.free
    assert.ok(Number.isSafeInteger(sockets)&&sockets>=0,'Invalid proxy connection count')
    let listener
    const counts=phases.map(sample=>{
      const by=sample.byProcess
      assert.ok(Array.isArray(by)&&by.length>=2,'Missing process descriptors')
      for(const pair of by)assert.ok(Array.isArray(pair)&&pair.length===2&&
        pair.every(v=>Number.isSafeInteger(v)&&v>0),'Invalid process descriptors')
      const pids=by.map(([pid])=>pid)
      assert.equal(new Set(pids).size,pids.length)
      assert.deepEqual(pids.sort((a,b)=>a-b),sample.pids,'Different process tree')
      listener??=by[0][0]
      assert.equal(by[0][0],listener,'Listener changed during measurement')
      const [head,...children]=by
      const renderer=children.reduce((n,[,fds])=>n+fds,0)
      assert.equal(head[1]+renderer,sample.fds,'Descriptors differ from process total')
      return [head[1],renderer]
    })
    const [,end,idle]=counts
    const extra=end[1]-idle[1]
    const fits=extra>=0&&extra<=sockets&&end[0]-idle[0]===sockets+extra
    observed.push({sockets,listener:end[0],renderer:end[1],idleListener:idle[0],idleRenderer:idle[1],fits})
  }
  const med=key=>median(observed.map(r=>r[key]))
  return {sockets:med('sockets'),listener:med('listener'),renderer:med('renderer'),
    idleListener:med('idleListener'),idleRenderer:med('idleRenderer'),fits:observed.filter(r=>r.fits).length}
}

export function verifyComparison(report,engine,mix){
  assert.equal(report.live,undefined,'Keep live builds separate from the snapshot comparison')
  assert.notEqual(report.qualifies,false,'A control cannot replace a release comparison')
  return verifyCosts(report,engine,mix,false)
}

// Measure host variation using two labels for the same compiled candidate.
// Keep the same evidence checks and timing plan. Do not relabel either run.
export function verifyControl(report){
  const {config:{mode,engine,mix},builds:{A,B}}=report
  assert.equal(mode,'control','Expected a control run')
  assert.equal(report.qualifies,false,'Mark this run as diagnostic')
  assert.equal(report.live,undefined,'The live comparison has its own delivery policy')
  assert.ok(engines.includes(engine)&&['shop','public'].includes(mix))
  assert.ok(A.sdk&&A.executable&&A.version)
  assert.deepEqual(A,B,'Both control launches need the identical candidate')
  return verifyCosts(report,engine,mix,false,true)
}

// This is a separate product choice. Never treat an all-live run as evidence
// for the default build or accept a snapshot as a successful live request.
export function verifyLiveComparison(report){
  const {live,builds:{A,B}}=report
  assert.match(live.source,/^[a-f0-9]{64}$/)
  assert.ok(liveOnlyBaseline(A),'Expected a verified live-only SDK and host pair')
  assert.notEqual(A.sdk,B.sdk)
  assert.equal(B.host,B.runtime.hostSha256)
  assert.ok(B.runtime.hostSha256)
  verifyExecutableCopy(B,report.target,0,true)
  return verifyCosts(report,'standalone','public',true)
}

function verifyCosts(report,engine,mix,live,control=false){
  const {config}=report
  assert.equal(config.probe,undefined,'Keep diagnostic runs separate from qualification')
  assert.deepEqual(config,{mode:control?'control':'compare',engine,peer:engine,mix,
    ...pairedPlan,...(live&&{delivery:'live'})},'Use the full balanced qualification plan')
  if(!control)assert.notEqual(report.builds.A.sdk,report.builds.B.sdk,'Release comparisons require different SDKs')
  return verifyPairs(report,engine,mix,live)
}

// Share every workload and timing assertion with the original comparison.
// A file probe must never qualify, even when its summary looks better.
export function verifyFileWorkload(report){
  const {config,builds:{A,B}}=report
  const {engine}=config
  assert.equal(report.qualifies,false)
  assert.equal(report.live,undefined)
  assert.ok(engines.includes(engine))
  assert.ok(A.sdk&&B.sdk&&A.sdk!==B.sdk)
  assert.deepEqual(config,{mode:'compare',engine,peer:engine,mix:'shop',probe:'files',...pairedPlan})
  return {...verifyPairs(report,engine,'shop',false),qualifies:false}
}

function verifyPairs(report,engine,mix,live){
  const {config,result:{pairs,summary,initial}}=report
  assert.equal(pairs.length,config.rounds,'Missing balanced pairs')
  for(const key of ['A','B']){
    verifyWorker(initial[key],engine)
    assert.equal(initial[key].readinessRequests,1)
  }
  for(const [index,pair] of pairs.entries()){
    assert.equal(pair.order,index%2?'BA':'AB')
    assert.deepEqual(pair.A.checks.counts,pair.B.checks.counts)
    for(const name of ['A','B']){
      const row=pair[name]
      assert.equal(Object.hasOwn(row,'fileSamples'),config.probe==='files','Unexpected file diagnostic')
      assert.equal(row.name,name)
      assert.equal(row.readinessRequests,1)
      verifyResources(engine,[row.before,row.after,row.retention?.retained])
      assert.deepEqual(Object.keys(row.checks.proxy.engines),[name+'-'+engine])
      work(row,config,live||(name==='A'&&liveOnlyBaseline(report.builds.A)))
      const {scheduled,service,total}=row.measured
      for(const p of [50,95,99]){
        assert.equal(row.metrics['msP'+p],scheduled['p'+p])
        assert.equal(row.metrics['serviceP'+p],service['p'+p])
        assert.equal(row.metrics['reserveP'+p],row.checks.opening?.scheduled['p'+p])
      }
      assert.equal(row.metrics.cpuUsPerRequest,round(1000*round(row.after.cpuMs-row.before.cpuMs)/total))
      for(const k of ['rssMiB','fds'])assert.equal(row.metrics[k],row.after[k])
      for(const k of ['startupMs','readyMs','shutdownMs'])assert.equal(row.metrics[k],row.exit[k])
      assert.equal(row.metrics.rps,row.measured.rps)
      assert.equal(row.metrics.driverP99,row.measured.delay.p99)
      if(config.idle){
        const {retained,connections}=row.retention
        assert.equal(row.metrics.idleFds,retained.fds)
        assert.equal(row.metrics.idleRssMiB,retained.rssMiB)
        assert.equal(connections.used,0)
        assert.ok(retained.fds<=row.before.fds+4,'Check retained descriptors')
      }
    }
  }
  assert.deepEqual(summary,paired(pairs))
  const byWork={}
  // The median of the whole shop can hide a change limited to one page
  // or to a form. Apply the same paired rule to each traffic class.
  const latencies=row=>({metrics:Object.fromEntries(Object.entries(row.measured.byWork).flatMap(
    ([mode,values])=>['p50','p95','p99'].map(field=>[mode+'/'+field,values[field]])))})
  const workPairs=paired(pairs.map(({order,A,B})=>({order,A:latencies(A),B:latencies(B)})))
  for(const mode of Object.keys(pairs[0].A.measured.byWork)){
    byWork[mode]=['A','B'].map(name=>{
      const rows=pairs.map(pair=>pair[name].measured.byWork[mode])
      return {count:rows.reduce((n,row)=>n+row.count,0),p50:round(median(samples(rows,'p50'))),
        p95:round(median(samples(rows,'p95'))),p99:round(median(samples(rows,'p99')))}
    })
  }
  const risks={...summary,...workPairs}
  const keys=field=>Object.keys(risks).filter(key=>risks[key][field])
  const totals={}
  for(const key of ['A','B']){
    const rows=pairs.map(pair=>pair[key])
    const total=fn=>rows.reduce((n,row)=>n+fn(row),0)
    const peak=fn=>Math.max(...rows.map(fn))
    const sockets=config.idle?{samples:rows.length,
      matched:rows.filter(r=>r.after.fds-r.retention.retained.fds===r.retention.connections.free).length,
      maxOpen:peak(r=>r.after.fds),maxCached:peak(r=>r.retention.connections.free),
      idle:[...new Set(rows.map(r=>r.retention.retained.fds))].sort((a,b)=>a-b)}:undefined
    if(sockets&&engine==='blood'&&mix==='public'){
      const counts=publicDescriptors(rows)
      if(counts)sockets.byProcess=counts
    }
    totals[key]={firstReadyMs:initial[key].readyMs,readinessRequests:pairs.length+1,sockets,
      heldVisits:total(row=>row.warmup.sessionWait.count+row.measured.sessionWait.count),
      maxWaitMs:peak(row=>Math.max(row.measured.sessionWait.maxMs,row.warmup.sessionWait.maxMs)),
      setup:total(row=>row.checks.setup),warmup:total(row=>row.warmup.total),
      timed:total(row=>row.measured.total),timedWallMs:total(row=>row.measured.wallMs),
      forms:total(row=>row.checks.submitted),changes:total(row=>row.checks.journal+row.checks.shopEffects),
      prerendered:total(row=>row.checks.prerendered??0),peakConcurrency:peak(row=>row.measured.peak),
      peakQueue:peak(row=>row.measured.queuePeak),peakWorkerQueue:peak(row=>row.exit.metrics?.queuePeak??0)}
  }
  assert.equal(!!totals.A.sockets?.byProcess,!!totals.B.sockets?.byProcess,'Incomplete descriptor records')
  return {config,totals,summary,byWork,workPairs,investigate:keys('investigate'),consistent:keys('consistent')}
}
