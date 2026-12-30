// Render only after gate.mjs has recomputed the data from the original files.
// This deliberately reports local checks separately from release approval.
import { engines } from './audit.mjs'
import { round } from './measure.mjs'

const labels={blood:'Default',standalone:'Standalone'}
const count=n=>n.toLocaleString('en-US')
const sum=(list,fn)=>list.reduce((n,x)=>n+fn(x),0)
const delta=n=>(n>0?'+':'')+n+'%'
const time=row=>[row.p50,row.p95,row.p99].join(' / ')
const values=({previous,candidate,deltaPct})=>previous+' to '+candidate+' ('+delta(deltaPct)+')'
const readings=row=>[row.warm,row.sampledPeak,row.idle].map(round).join(' / ')

export function reportMarkdown(summary){
  const {archives,builds,browsers,machine,upgrades}=summary
  const lines=[]
  function paragraph(...body){lines.push(...body,'')}
  function table(head,rows){
    const line=items=>'| '+items.join(' | ')+' |'
    paragraph(line(head),line(head.map(()=>'---')),...rows.map(line))
  }
  const engine=k=>summary.engines[k]
  const mixed=Object.values(upgrades??{})
  const runs=[...engines.map(k=>engine(k).soak),...mixed]
  const label=r=>r.engine===r.peer?labels[r.engine]:labels[r.engine]+' to '+labels[r.peer]
  paragraph('# Local Vessel rehearsal',
    '',archives.previous.version+' to '+archives.current.version+' on '+summary.target+
    ', '+machine.cpu+', Node '+summary.node+'. This report covers the measured machine and archives. '+
    'Independent review and a canary on the target infrastructure remain separate.')
  table(['Candidate','Local gate','Blocking findings','Other increases to investigate'],
    engines.map(k=>{
      const {blocked,watch}=engine(k)
      return [labels[k],blocked.length?'Blocked':'Passed',blocked.join(', ')||'None',watch.length]
    }))
  if(!mixed.length)paragraph('The two hour-long cross-engine upgrades were omitted.')
  else for(const row of mixed)if(row.memoryReview)paragraph('**Blocked** pending retained memory review for '+label(row)+'.')

  paragraph('## Continuous traffic',
    'Each row is a separate run. The single-engine rows rotate between two candidate builds. '+
    'Cross-engine rows start on the previous version and return to it. Latency starts at the scheduled arrival.')
  table(['Run','Timed requests','Seconds','Requests/s','p50 / p95 / p99 ms','CPU µs/request','Sessions','Cycles'],
    runs.map(r=>[label(r),count(r.requests),round(r.seconds),r.rps,time(r.scheduled),r.cpuUsPerRequest,
      count(r.identities),r.cycles]))
  paragraph('The slowest single request is split into time waiting for dispatch and time from dispatch to validation. '+
    'The latter includes the proxy and driver. The phase is observed at dispatch. It cannot establish why the request was slow.')
  table(['Run','p99.9 / p99.99 ms','At least 100 ms','Slowest ms','Wait + service ms','Request','Responder','Phase'],
    runs.map(r=>{
      const {phases,longest:{scheduled:x}}=r.tails
      return [label(r),r.scheduled.p999+' / '+r.scheduled.p9999,count(sum(Object.values(phases),p=>p.ms100)),
        x.scheduled,x.delay+' + '+x.service,x.mode,x.instance,x.phase+' '+x.rotation]
    }))
  paragraph('The driver receives ticks from a separate clock. Arrival lag measures how late the newest scheduled request '+
    'in a tick reached the driver. Active and waiting counts exclude the new batch. The largest batch can be a different tick.')
  table(['Run','Clock ticks','Largest batch','Worst arrival lag ms','At request','Active / waiting then'],runs.map(r=>{
    const c=r.arrivalClock
    return [label(r),count(c.ticks),count(c.largestBatch),c.lagMs,count(c.at),c.active+' / '+c.waiting]
  }))
  paragraph('The counts below include warmup. Setup reads and readiness probes are separate. '+
    'The independent store checks count journal commits and shelf changes. The 422 responses are planned validation failures.')
  table(['Run','Warmup','Setup + probes','Submitted / forwarded / executed','Journal / shelf','422'],
    runs.map(r=>[label(r),count(r.warmup),r.setup+' + '+r.probes,
      [r.forms,r.forwarded,r.executions].map(count).join(' / '),
      [r.accountCommits,r.shopChanges].map(count).join(' / '),count(r.statuses[422])]))
  paragraph('Every visitor opens a private shelf before warmup. The first-save rows are a subset of the shelf changes.')
  table(['Run','Openings','Rate offered','p50 / p95 / p99 ms','First saves'],
    runs.map(r=>[label(r),count(r.opening.total),r.opening.rate,time(r.opening.scheduled),count(r.firstSaves)]))
  paragraph('RSS and descriptors show the persistent replica after warmup, its sampled peak across cycles and its idle reading. '+
    'Ready and shutdown times are medians for the rotating replica. Peak active requests and queue refer to the driver.')
  paragraph('Each withdrawal begins with a native POST sent upstream and no reply headers yet. '+
    'The proxy sends new arrivals to A and waits for a complete redirect from B before shutdown.')
  table(['Run','RSS MiB','Descriptors','Active / queued','Ready / shutdown ms','Withdrawals with a POST','Longest drain ms'],
    runs.map(r=>[label(r),readings(r.rssMiB),readings(r.fds),r.peakConcurrency+' / '+r.peakQueue,
      r.readyMs+' / '+r.shutdownMs,r.withdrawalsInFlight+' / '+r.cycles,r.maxDrainMs]))

  paragraph('## Previous version and candidate',
    'Each entry shows the two process medians and the median paired change over 16 pairs. '+
    'Each request comparison offers 800 requests/s. The public fixture includes one signed-in pair per 16 reads.')
  const cases=engines.flatMap(k=>['shop','public'].map(mix=>[labels[k]+' '+mix,engine(k)[mix]]))
  table(['Workload','p50 ms','p95 ms','p99 ms','CPU µs/request'],cases.map(([name,{summary:s}])=>
    [name,...[s.msP50,s.msP95,s.msP99,s.cpuUsPerRequest].map(values)]))
  table(['Workload','First ready ms','Warm ready ms','Shutdown ms','Post-idle RSS MiB'],cases.map(([name,{summary:s,totals}])=>
    [name,totals.A.firstReadyMs+' to '+totals.B.firstReadyMs,values(s.readyMs),values(s.shutdownMs),values(s.idleRssMiB)]))
  const sockets=engine('blood').public.totals
  if(sockets.A.sockets?.byProcess&&sockets.B.sockets?.byProcess){
    paragraph('Default public reads. Counts are separate medians at the end of traffic and after cooldown. '+
      'The model allows one listener descriptor per proxy connection and a further pair per renderer link. '+
      'Matching totals do not establish why the pool grew. The release check uses the full descriptor count.')
    table(['Release','Proxy connections','Listener end / idle','Renderers end / idle','Runs matching model'],
      ['A','B'].map(key=>{
        const {byProcess:p,samples}=sockets[key].sockets
        return [key==='A'?'Previous':'Candidate',p.sockets,p.listener+' / '+p.idleListener,
          p.renderer+' / '+p.idleRenderer,p.fits+' / '+samples]
      }))
  }
  paragraph('If the same visitor still has a pending request, the next visit waits in its driver slot. '+
    'That wait counts toward dispatch delay and scheduled latency. Counts include warmup.')
  table(['Run','Visits held for an earlier reply','Longest wait ms'],[
    ...runs.map(r=>{
      const {warmup,measured}=r.sessionWait
      return [label(r),warmup.count+measured.count,Math.max(warmup.maxMs,measured.maxMs)]
    }),
    ...cases.map(([name,{totals:{A,B}}])=>[name+' (previous / candidate)',A.heldVisits+' / '+B.heldVisits,A.maxWaitMs+' / '+B.maxWaitMs])
  ])
  paragraph('Default builds took '+values(builds.summary.regularMs)+' ms. Standalone builds took '+
    values(builds.summary.standaloneMs)+' ms. The executable changed from '+count(builds.bytes.A)+' to '+count(builds.bytes.B)+' bytes.')

  const flags=[]
  for(const k of engines){
    const e=engine(k)
    for(const scope of ['shop','public','overload']){
      for(const [key,r] of Object.entries({...e[scope].summary,...e[scope].workPairs})){
        if(r.investigate)flags.push([labels[k]+' '+scope,key,values(r),r.worse+' / '+(scope==='overload'?e.overload.rounds:16),
          r.costByOrder.map(delta).join(' / '),r.consistent?'Block':'Investigate'])
      }
    }
    const build=builds.summary[k==='blood'?'regularMs':'standaloneMs']
    if(build.investigate)flags.push([labels[k],'build ms',values(build),build.worse+' / 16',
      build.costByOrder.map(delta).join(' / '),build.consistent?'Block':'Investigate'])
  }
  if(flags.length){
    paragraph('### Cost increases over 5%',
      'Review the paired counts and both launch orders. A throughput decrease counts as a cost increase. '+
      'The automatic block requires at least three quarters of pairs and both order medians above 5%.')
    table(['Run','Measure','Before to after','Pairs over 5%','Cost by order AB / BA','Action'],flags)
  }
  if(summary.delivery){
    const {visits,requests,blocked,routes}=summary.delivery
    paragraph('## Initial browser JavaScript',
      'Chrome made '+visits+' visits with empty caches. Each route had to match its build on both engines. '+
      'The table shows transferred and decoded script bytes with scripting enabled. '+
      'Of '+requests+' observed requests across both modes, '+blocked+' were blocked in the browser with scripting disabled.')
    table(['Route','Mode','Previous wire','Candidate wire','Previous raw','Candidate raw'],
      Object.entries(routes).map(([path,{mode,A,B}])=>[path,mode,count(A.wire),count(B.wire),count(A.raw),count(B.raw)]))
  }
  paragraph('## Old tabs and overload',
    'Browser rows count proxy traffic during the tab exercises. Each case loses a writer before the browser receives its response. '+
    'A cancelled speculative script requires a successful replacement. Fault injection and recovery have separate request counts.')
  table(['Browser','Cases','Requests','Form submissions','Incomplete replies','Replaced scripts'],
    Object.entries(browsers).map(([name,row])=>[name,row.cases,count(row.totals.requests),row.submissions,
      row.totals.incomplete,row.totals.cancelledPreloads]))
  paragraph('A separate account switch uses two profiles at revision zero. Old forms must neither update nor sign out the new account. '+
    'Only a fresh form may commit.')
  table(['Browser','Switch cases','Requests','Form submissions','Conflicts','Commits'],
    Object.entries(browsers).map(([name,{switches:s}])=>[name,s.cases,count(s.requests),s.submissions,s.rejected,s.committed]))
  paragraph('The first-save tests kill the writer before it sends any headers. A receipt in SQLite survives the lost reply. '+
    'Only a confirmed rollback permits a second user submission. Capacity tests include an expired key and a failed transaction.')
  table(['Browser','Worker losses','Requests','POSTs','Already saved','Explicit second saves','Effects','Capacity requests'],
    Object.entries(browsers).map(([name,{first:f}])=>[name,f.cases,count(f.requests),f.posts,f.committedBeforeLoss,
      f.explicitResubmissions,f.effects,f.capacityRequests]))
  paragraph('A separate check starts two tabs with an empty cookie jar. A late first page overwrites the main cookie '+
    'after a save on B. Both tabs must find the same record through B and after rollback to A. The guest sees none.')
  table(['Browser','Tab races','Requests','Probes','POSTs','Acknowledged','Interrupted after commit','Pruned','Effects'],
    Object.entries(browsers).map(([name,{tabs:t}])=>[name,t.cases,count(t.requests),t.probes,t.posts,
      t.acknowledged,t.lost,t.pruned,t.effects]))
  paragraph('Both replicas must open the shop while an older writer releases its lock. The next two bursts hold the ledger '+
    'and shelf writers for 420 ms each. The delay and queue below include these deliberate holds. '+
    'Each browser run also checks a 1.7 second hold and recovery from a longer one.')
  table(['Run','Pairs','Requests','Forms','Effects','422','Worst burst p99 ms','Peak driver queue','Longest read during long hold ms'],
    Object.entries(browsers).map(([name,{pressure:p,contention:c}])=>[name,p.cases,count(p.requests),p.posts,
      p.committed,p.invalid,p.slowestP99,p.queuePeak,c.longestRead]))
  paragraph('For each engine the recovery drill fires a local alert under intentional overload and clears it after 32 healthy reads. '+
    'The ratios count 503 responses with retry and no-store headers among all 503s. Paused p95 is the second '+
    'slowest of 20 reads beside four paused transfers. Recovery p95 covers 32 reads after the burst.')
  table(['Engine','Rounds','Previous','Candidate','Paused p95 ms','Recovery p95 ms','Recovery batch ms'],engines.map(k=>{
    const {samples,summary:s}=engine(k).overload
    const covered=name=>sum(samples,r=>r[name].protectedRejects)+' / '+sum(samples,r=>r[name].burst[503])
    return [labels[k],samples.length,covered('A'),covered('B'),values(s.concurrentP95),values(s.recoveryP95),values(s.recovery32Ms)]
  }))
  if(summary.contract){
    const {responses,rejected}=summary.contract
    paragraph('## Route and build checks',
      count(responses)+' responses matched across three slash policies on Blood + Node, the direct Node listener and Blood + V8. '+
      rejected+' rejected builds left the last good executable intact. These totals exclude the browser and database checks.')
  }
  paragraph('The JSON summary records the archive identities, each source report digest and the complete paired results.')
  return lines.join('\n')
}
