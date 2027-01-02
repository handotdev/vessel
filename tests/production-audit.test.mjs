import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { websiteRuntimeName } from './test-sdk.mjs'
import { launches, matchRuns } from './production/control.mjs'
import { engines, verifyBuilds, verifyBuildTimings, verifyComparison, verifyControl, verifyLiveComparison, verifySoak, verifySwitches, verifyWire } from './production/audit.mjs'
import { comparePrerender, paired } from './production/compare.mjs'
import { checkElapsed, now, stamp } from './production/clock.mjs'
import { paced, percentile, readerWindows, tailTimings } from './production/measure.mjs'
import { reportMarkdown } from './production/report.mjs'
import { scopes } from './production/scope.mjs'
import { profiledReads } from './production/profile.mjs'
import { verifyFirst } from './production/resilience.mjs'
import { verifyReturned } from './production/returned.mjs'
import { runLanes } from './production/restart.mjs'
import { verifyDatabase } from './production/postgres/audit.mjs'
import { verifyShopData, verifySnapshot } from './production/views.mjs'
import { withdraw } from './production/soak.mjs'
import { releases } from '../examples/shop/lib/seed.server.ts'
import { checkRecovery, recoveryRounds } from './production/overload-audit.mjs'

test('a pause moving past request 20 cannot hide in the next 500 reads',()=>{
  const before=Array(520).fill(1)
  before.fill(2,490).fill(3,514)
  before[18]=7
  before[19]=9
  const after=before.slice()
  after[19]=1
  after[20]=9
  const sample=a=>readerWindows(a.slice(0,20),a.slice(20))
  assert.equal(percentile(before.slice(0,20),95),7)
  assert.equal(percentile(after.slice(0,20),95),1)
  const prior=sample(before)
  assert.deepEqual(prior,{next20Max:1,first40Ms:54,allP95:2,allP99:3,allMs:570})
  assert.deepEqual(sample(after),{...prior,next20Max:9})
  assert.throws(()=>sample(after.slice(0,-1)))
  assert.throws(()=>sample(after.with(519,NaN)))
})

test('overload decisions use complete samples and both launch orders',()=>{
  const batch=(n,ms)=>({p50:ms,p95:ms,p99:ms,statuses:Array(n).fill(200),latency:Array(n).fill(ms)})
  const cpu=cpuMs=>({pids:[10],cpuMs,rssMiB:64,fds:24})
  const alert=[{phase:'overload',at:'2026-10-10T00:00:01Z',firing:true,samples:288,failures:32},
    {phase:'recovery',at:'2026-10-10T00:00:02Z',firing:false,samples:32,failures:0}]
  function trial(engine,name){
    const loss=engine==='blood'&&name==='B'
    const routed={[name+'-'+engine]:364}
    const proxy={wrongEngine:0,incomplete:0,failed:0,requests:364,completed:364,forwarded:364,
      statuses:{200:332,503:32},routed,engines:{...routed}}
    return {engine,name,readinessRequests:1,slowBytes:4*1024*1024,readyMs:12,shutdownMs:11,recoveryMs:34,
      before:cpu(1),atCapacity:cpu(20),peak:cpu(80),recovered:cpu(92),after:cpu(93),retained:cpu(94),
      elapsedMs:14000,wallMs:14000,trafficMs:1500,status:{200:256,503:32},protectedRejects:32,proxy,
      start:'2026-10-10T00:00:00.000Z',finish:'2026-10-10T00:00:14.000Z',
      begin:10,end:14010,samplingMs:[0,.1],idleMs:11000,
      burst:Array.from({length:288},(_,i)=>({ms:i<32?10:1350,status:i<32?503:200})),
      overload:{p50:1350,p95:1350,p99:1350,cpuUsPerRequest:250,rps:192},
      alert,warmup:batch(20,1),concurrent:batch(20,loss?1.2:1),healthy:batch(32,1),
      workers:{faults:0,timeouts:0,dbBusy:0,errors:0,final:{active:0,queued:0,bytes:0}}}
  }
  const rounds=recoveryRounds
  assert.equal(rounds,32)
  const cases=Array.from({length:rounds},(_,i)=>(i%4<2?engines:[...engines].reverse())
    .flatMap(engine=>[...(i%2?'BA':'AB')].map(name=>trial(engine,name)))).flat()
  const source={rounds,cases}
  const actual=checkRecovery(source,'blood').summary
  assert.equal(actual.concurrentP95.consistent,true)
  assert.deepEqual(actual.concurrentP95.costByOrder,[20,20])
  assert.equal(checkRecovery(source,'standalone').summary.concurrentP95.consistent,false)
  assert.throws(()=>checkRecovery({rounds:8,cases:cases.slice(0,32)},'blood'))
  for(const change of [
    row=>row.samplingMs[1]=56.307,row=>delete row.samplingMs,row=>row.samplingMs[0]=null,
    row=>row.begin++,row=>row.finish=row.start,row=>row.idleMs=10,row=>row.idleMs=14000,
    row=>{row.wallMs+=50;row.finish='2026-10-10T00:00:14.050Z'},
    row=>row.concurrent.p95=.002,row=>row.healthy.latency.pop(),row=>row.warmup.latency[0]=-1,
    row=>row.burst[0].status=200,row=>row.overload.cpuUsPerRequest++,row=>row.overload.rps++,
    row=>row.atCapacity.pids.push(12),row=>row.alert.pop(),row=>row.protectedRejects--,
    row=>row.burst.pop(),row=>row.recoveryMs=1,row=>row.retained.fds+=4
  ]){
    const altered={rounds,cases:[...cases]}
    altered.cases[1]=structuredClone(cases[1])
    change(altered.cases[1])
    assert.throws(()=>checkRecovery(altered,'blood'),String(change))
  }
})

test('slow requests record the issuing phase, responding engine and components of the same sample',()=>{
  const timer=tailTimings()
  const start=timer.stage
  const reply={status:200,instance:'A-blood',mode:'accountData',timing:'ingress;dur=1, handler;dur=3.41'}
  timer.mark(1,'forward')
  timer.record(2,timer.stage,2,reply,60,5)
  timer.record(1,start,1,reply,0.086,101)
  timer.record(4,timer.stage,1,{...reply,instance:'B-standalone',timing:undefined},12,99)
  const {phases,longest}=timer.receipt
  assert.equal(longest.scheduled.index,4)
  assert.equal(longest.scheduled.instance,'B-standalone')
  assert.equal(longest.scheduled.handler,undefined)
  assert.equal(longest.service.index,1)
  assert.equal(longest.service.handler,3.41)
  assert.equal(longest.service.phase,'original')
  assert.equal(longest.delay.index,2)
  assert.equal(longest.delay.active,2)
  assert.equal(longest.delay.scheduled,65)
  assert.deepEqual(phases.forward,{count:2,ms10:2,ms50:2,ms100:1,ms500:0})
  assert.deepEqual(phases.original,{count:1,ms10:1,ms50:1,ms100:1,ms500:0})
})

test('a stalled comparison separates a blocked writer from reads waiting behind it without storing arbitrary headers',()=>{
  const t=tailTimings()
  const record=(i,mode,duration,timing)=>t.record(i,t.stage,3,{mode,status:mode==='shopForm'?303:200,
    instance:'A-blood',timing},1,duration)
  record(4,'shopForm',12,'handler;dur=8.51, custom;desc=private-member-11')
  record(5,'shopForm',430,'load;dur=406, handler;dur=412.725, ingress;dur=3')
  record(6,'saved',470,'ingress;dur=452, modules;dur=2.1, handler;dur=3')
  record(7,'saved',11,'ingress;dur=1.1, load;dur=7, handler;dur=8')
  record(8,'identity',9.999,'handler;dur=2')
  record(9,'publicFile',99)
  assert.equal(t.receipt.longest.service.index,6)
  const slow=t.receipt.slow
  assert.ok(slow,'Missing breakdown of requests delayed after dispatch')
  assert.deepEqual(Object.keys(slow).sort(),['publicFile','saved','shopForm'])
  assert.equal(slow.shopForm.count,2)
  assert.equal(slow.shopForm.maxHandler.index,5)
  assert.equal(slow.shopForm.maxHandler.handler,412.725)
  assert.equal(slow.shopForm.maxHandler.load,406)
  assert.equal(slow.saved.maxHandler.index,7)
  assert.equal(slow.saved.maxIngress.index,6)
  assert.equal(slow.saved.maxIngress.ingress,452)
  assert.equal(slow.saved.maxIngress.modules,2.1)
  assert.deepEqual(slow.publicFile,{count:1})
  assert.doesNotMatch(JSON.stringify(t.receipt),/private-member|custom;desc/)
})

test('rollback closes admission after sending a native write and drains the actual response',async()=>{
  const stable={instance:'A-blood'},other={instance:'B-standalone',engine:'standalone'}
  for(const failure of [null,'early','lost','partial','rejected','redirect','engine']){
    let reply,to,pending=2
    const request=new EventEmitter(),monitor={},row={rotation:2}
    const front={stats:{forwardedPosts:23,routed:{'B-standalone':41}},
      route(server){to=server},pending:()=>pending}
    const job=withdraw({monitor,front,stable,other,row,traffic:()=>[9,10]})
    monitor.post(stable,'/account',request,()=>reply)
    monitor.post(other,'/',request,()=>reply)
    assert.equal(request.listenerCount('finish'),0)
    monitor.post(other,'/account',request,()=>reply)
    assert.equal(to,undefined)
    const ok={complete:true,statusCode:303,headers:{location:'/account','x-bless-engine':'standalone'}}
    if(failure==='early')reply=ok
    request.emit('finish')
    if(failure==='early'){
      await assert.rejects(job,/too late/)
      assert.equal(to,undefined)
      assert.deepEqual(monitor,{})
      continue
    }
    assert.equal(to,stable)
    assert.equal(row.pending,2)
    if(failure!=='lost')reply=ok
    if(failure==='partial')reply.complete=false
    if(failure==='rejected')reply.statusCode=422
    if(failure==='redirect')reply.headers.location='/'
    if(failure==='engine')reply.headers['x-bless-engine']='blood'
    monitor.idle(stable)
    assert.equal(row.drainMs,undefined)
    pending=0
    monitor.idle(other)
    if(failure)await assert.rejects(job)
    else{
      await job
      assert.deepEqual(row.write,{instance:other.instance,path:'/account',post:23,assignment:41,status:303})
      assert.deepEqual(row.rollback,[9,10])
    }
    assert.deepEqual(monitor,{})
  }
})

test('the first catalog, record details and hydration agree with the fixture and the current visitor',()=>{
  const initial=['blue-hour']
  const records=releases.map(({price,artist,year,genre,title,slug,tracks})=>({
    price,artist,year,genre,title,slug,format:tracks.length>4?'LP':'12″ EP'
  }))
  const catalog={initial,records,query:'',genre:'',testing:false}
  const list=records.map(r=>'<li data-slug="'+r.slug+'"></li>').join('')
  const html=data=>'<script id="__bless" type="application/json">'+JSON.stringify({build:'a',data})+'</script>'
  const account={owner:'member',revision:1}
  const field='<input name="revision" value="1"/>'
  verifySnapshot(list+html(catalog),'a',null,initial)
  verifySnapshot(field+html(account),'a',account)
  verifyShopData('detail',{...releases[0],initial},initial,'blue-hour')
  assert.throws(()=>verifyShopData('detail',{...releases[0],tracks:[],initial},initial,'blue-hour'))
  assert.throws(()=>verifyShopData('homeData',{...catalog,records:records.slice(0,3)},initial))
  assert.throws(()=>verifySnapshot(list+html(catalog),'b',null,initial))
  assert.throws(()=>verifySnapshot(list+html(catalog),'a',null,[]))
  assert.throws(()=>verifySnapshot(list+html(catalog)+html(account),'a',null,initial))
  assert.throws(()=>verifySnapshot(field+html({...account,owner:'another'}),'a',account))
  assert.throws(()=>verifySnapshot(field+html({...account,revision:2}),'a',account))
  assert.throws(()=>verifySnapshot(html(account),'a',account))
  catalog.records[0].price++
  assert.throws(()=>verifyShopData('homeData',catalog,initial))
})

test('the rollback runtime name requires a supported target and the exact website SDK',()=>{
  const folder=mkdtempSync(join(tmpdir(),'vessel-pin-'))
  try{
    const sdk=join(folder,'website.tgz')
    writeFileSync(sdk,'different SDK')
    assert.throws(()=>websiteRuntimeName(sdk,'linux-x86'),/Unknown runtime target/)
    assert.throws(()=>websiteRuntimeName(sdk,'linux-x64'),error=>error.code==='ERR_ASSERTION'&&error.actual.startsWith('sha512-'))
  }finally{rmSync(folder,{recursive:true,force:true})}
})

test('the database check requires every pair, journal count and performance flag',()=>{
  const sdk=version=>({version,framework:{integrity:version}})
  const pin=version=>({version,sdk:version,build:'0123456789abcdef'})
  const settings={previous:sdk('v1'),candidate:sdk('v2'),compare:true,dbImage:'postgres',nodeImage:'node',pg:'pg'}
  const pins={previous:pin('v1'),candidate:pin('v2'),revision:'revision'}
  function batch(mode,total){
    const distribution={p50:1,p95:2,p99:3,max:4}
    const series={...distribution,count:total,mean:1.2,p999:4,p9999:4}
    return {timing:{rate:400,total,limit:64,peak:5,queuePeak:0,start:'2026-12-25T00:00:00Z',statuses:{200:total},
      arrivalClock:{ticks:total,largestBatch:1,lagMs:.001,at:1,active:0,waiting:0},
      sessionWait:{count:0,totalMs:0,maxMs:0},
      elapsedMs:total*2.5,wallMs:total*2.5,samplingMs:[0,0],rps:400,scheduled:series,service:series,delay:series,
      byWork:{[mode]:series}},profile:{handler:distribution,outside:distribution,roundTrip:distribution}}
  }
  function side(key,n){
    const instance='shop-'+key+'-'+n
    const pin=key==='A'?pins.previous:pins.candidate
    const stats={requests:21600,forwarded:21600,completed:21600,posts:21600,forwardedPosts:21600,
      wrongEngine:0,incomplete:0,failed:0,assets:0,routed:{[instance]:21600},engines:{[instance]:21600},statuses:{200:21600}}
    const baseline={pids:[1,2],fds:26,rssMiB:100,cpuMs:100}
    const cpu=key==='A'?200:220
    const metrics={readyMs:10,shutdownMs:25,idleFds:26,idleRssMiB:100,cpuUsPerRequest:cpu}
    for(const name of ['save','duplicate']){
      for(const field of ['service','scheduled','handler','outside','roundTrip'])
        for(const [i,q] of ['p50','p95','p99'].entries())metrics[name+'/'+field+'/'+q]=i+1
      metrics[name+'/driver/p99']=3
    }
    const after={...baseline,cpuMs:100+cpu*20}
    return {key,instance,pin,metrics,stats,readyMs:10,shutdownMs:25,before:baseline,between:baseline,after,idle:after,
      actions:21600,submitted:21600,effects:11600,openConnections:0,
      warmup:batch('warm',1600),save:batch('save',10000),duplicate:batch('duplicate',10000)}
  }
  const pairs=Array.from({length:16},(_,i)=>({order:i%2?'BA':'AB',A:side('A',i+1),B:side('B',i+1)}))
  const comparison={mode:'load',pins,pairs,rate:400,sessions:10000,limit:64,warm:1600,summary:paired(pairs),
    machine:{os:'linux',arch:'arm64',commit:'revision',node:'node'},blocked:['cpuUsPerRequest'],
    totals:{submitted:691200,actions:691200,effects:371200,timed:640000}}
  const report={dbImage:'postgres',nodeImage:'node',pg:'pg',driver:'pg',platform:'linux',arch:'arm64',node:'node',
    totals:{200:47,401:1,409:1,422:1,503:1},migrations:2,interrupted:1,effects:5,openConnections:0,reconnected:6,comparison}
  assert.deepEqual(verifyDatabase(report,settings).blocked,['cpuUsPerRequest'])
  for(const change of [
    t=>t.mode='pilot',t=>t.pairs.pop(),t=>t.pairs[0].order='BA',t=>t.pins.candidate.sdk='v1',
    t=>t.totals.effects--,t=>t.blocked.pop(),t=>t.summary.cpuUsPerRequest.worse--,
    (t,s)=>s.effects--,(t,s)=>s.stats.incomplete++,(t,s)=>s.stats.forwardedPosts--,(t,s)=>s.actions++,
    (t,s)=>s.openConnections++,(t,s)=>s.duplicate.timing.wallMs+=100,(t,s)=>s.save.timing.total--,
    (t,s)=>s.metrics['duplicate/handler/p50']++
  ]){
    const copy=structuredClone(report)
    change(copy.comparison,copy.comparison.pairs[15].B)
    assert.throws(()=>verifyDatabase(copy,settings),String(change))
  }
})

test('the operator learns about an unusable destination before verifying the kit or starting traffic',()=>{
  const home=mkdtempSync(join(tmpdir(),'vessel-check-output-'))
  const prior=join(home,'prior.json')
  try{
    writeFileSync(prior,'keep the first result')
    symlinkSync(import.meta.dirname,join(home,'inside'),'dir')
    for(const [file,reason] of [[prior,/already exists/],[join(home,'inside','output.json'),/outside the kit/]]){
      const run=spawnSync(process.execPath,[join(import.meta.dirname,'production/portable.mjs'),
        '--rehearse','--output',file],{encoding:'utf8',timeout:5000})
      assert.equal(run.status,1)
      assert.match(run.stderr,reason)
    }
    assert.equal(readFileSync(prior,'utf8'),'keep the first result')
  }finally{rmSync(home,{recursive:true,force:true})}
})

test('a short, unrelated, modified or translated receipt cannot qualify native hardware',()=>{
  const record={target:'linux-x64',version:'fixture',members:{file:'digest'},
    builds:{previous:{sdk:'A'},new:{sdk:'B'},stable:{sdk:'B'}}}
  const local={archive:'test archive',record,digest:'producer manifest'}
  const base={target:record.target,host:{os:'linux',arch:'x64',cpu:'machine',node:'v22.24.0',commit:record.version},
    machine:'x86_64',glibc:'glibc 2.36',markers:[],verifiedFiles:1,manifest:local.digest,
    builds:record.builds,full:true,nativeVerified:true,passed:true}
  for(const [patch,reason] of [
    [{full:false},/duration/],
    [{manifest:'different'},/manifest/],
    [{diagnostic:'blood'},/diagnostic/],
    [{archive:local.archive,extraFileRejected:true,changedFileRejected:true},/Docker/],
    [{host:{...base.host,cpu:'VirtualApple'}},/Translated CPU/],
    [{markers:['rosetta']},/Translation markers/]
  ])assert.throws(()=>verifyReturned(local,{...base,...patch},'native-x64'),reason)
  assert.throws(()=>verifyReturned(local,base,'unknown'),/explicit test plan/)
  assert.throws(()=>verifyReturned(local,base,'native-x64'),/Missing writer pressure results/)
  assert.throws(()=>verifyReturned(local,{...base,pressure:[]},'native-x64'),/writer pressure pairs/)
})

test('cold transfers match all three build modes and never add compressed or decoded JavaScript',()=>{
  const target='darwin-arm64'
  const pin=(version,host)=>({version,host,framework:{integrity:version+'-sdk'},runtimes:{[target]:{version:host}}})
  const pins={target,previous:pin('0.2.0-alpha.21','0.2.0-alpha.3'),current:pin('b','0.2.0-alpha.4')}
  const report={target,browser:'test',builds:{},samples:[]}
  const jsPath='/_bless/chunk-A.js'
  for(const [name,sdk] of [['A',pins.previous],['B',pins.current]]){
    const routes={}
    report.builds[name]={id:'a'.repeat(16),embeddedId:(name==='A'?'c':'a').repeat(16),version:sdk.version,
      sdk:sdk.framework.integrity,host:sdk.host,executable:'b'.repeat(64),js:'V8 test',runtime:sdk.runtimes[target],routes}
    for(const [path,mode] of Object.entries({'/':'html','/tempo':'islands','/search':'full'})){
      const html=path==='/'
      routes[path]={mode,scripts:html?{}:{[jsPath]:10},bytes:html?0:10,raw:html?{}:{[jsPath]:24}}
      for(const engine of engines)for(const js of [true,false]){
        const cache=mode==='islands'&&(name==='B'||engine==='blood')?'prerender':'none'
        report.samples.push({name,path,engine,js,cache,requests:html?['GET','POST','GET']:['GET','GET'],
          responses:html?[200,303,200]:js?[200,200]:[200],blocked:!js&&!html?[jsPath]:[],
          scriptResponses:js&&!html?[jsPath]:[],
          scripts:html?[]:js?[[jsPath,10,24]]:[[jsPath,0,0],[jsPath,0,0]]})
      }
    }
  }
  const got=verifyWire(report,pins)
  assert.equal(got.visits,24)
  for(const [version,host] of [
    ['0.2.0-alpha.32','0.2.0-alpha.5'],
    ['0.2.0-alpha.33','0.2.0-alpha.12'],
    ['0.2.0-alpha.34','0.2.0-alpha.17'],
    ['0.2.0-alpha.35','0.2.0-alpha.17']
  ]){
    const current=structuredClone(report)
    const previous=pin(version,host)
    Object.assign(current.builds.A,{version,sdk:previous.framework.integrity,runtime:previous.runtimes[target],host})
    const updated={...pins,previous}
    assert.deepEqual(verifyWire(current,updated),got)
    // The older standalone compiler emits its own live build ID for a prerendered site.
    const wrongBuild=structuredClone(current)
    wrongBuild.builds.A.embeddedId=wrongBuild.builds.A.id
    assert.throws(()=>verifyWire(wrongBuild,updated))
    // Even when the report and the supplied pins agree, reject mismatched release pairs.
    const wrongVersion=version.endsWith('.33')?'0.2.0-alpha.32':'0.2.0-alpha.33'
    const mismatch=structuredClone(current)
    mismatch.builds.A.version=wrongVersion
    assert.throws(()=>verifyWire(mismatch,{...updated,previous:{...previous,version:wrongVersion}}),
      /Unexpected SDK for the published live-only host/)
    const changed=structuredClone(current)
    changed.builds.A.runtime.hostSha256='a'.repeat(64)
    const withDescriptor={...previous,runtimes:{[target]:changed.builds.A.runtime}}
    assert.throws(()=>verifyWire(changed,{...updated,previous:withDescriptor}),
      /Unexpected candidate descriptor on the published host/)
  }
  assert.equal(got.blocked,8)
  assert.equal(got.routes['/'].B.wire,0)
  assert.deepEqual(got.routes['/tempo'].B,{wire:10,raw:24,scripts:1})
  for(const mutate of [
    r=>r.samples.pop(),r=>r.samples[0].scripts.push([jsPath,10,24]),r=>r.samples[0].requests.pop(),
    r=>r.samples[5].scripts[0][1]++,r=>r.samples[5].scriptResponses.push(jsPath),r=>r.samples[4].scriptResponses.pop(),
    r=>r.samples[3].scripts.push([jsPath,0,0]),r=>r.samples[5].scripts.push(['/unknown.js',0,0]),
    r=>r.samples[4].scripts[0][1]++,r=>r.samples[4].scripts[0][2]++,r=>r.samples[4].scripts.push([jsPath,10,24]),
    r=>r.samples[18].cache='none',r=>r.builds.B.host='somewhere else',
    r=>{r.builds.B.routes['/search'].raw[jsPath]++
      for(const sample of r.samples.filter(row=>row.path==='/search'&&row.name==='B'&&row.js))sample.scripts[0][2]++},
    r=>{const plan=r.builds.B.routes['/tempo'];plan.scripts[jsPath]++;plan.bytes++
      for(const sample of r.samples.filter(row=>row.path==='/tempo'&&row.name==='B'&&row.js))sample.scripts[0][1]++}
  ]){
    const copy=structuredClone(report)
    mutate(copy)
    assert.throws(()=>verifyWire(copy,pins),String(mutate))
  }
})

test('first-save receipts separate committed losses from explicit follow-up and enforce the reservation bound',()=>{
  const limits=[],cases=[]
  for(const a of engines){
    const b=engines.find(engine=>engine!==a)
    const routed={['A-'+a]:12,['B-'+b]:14}
    limits.push({engines:[a,b],writers:['A-'+a,'B-'+b],rolledBack:[1,0,0,0],duplicated:[0,1,1,1],
      full:16384,retained:16321,posts:10,executions:10,readinessRequests:2,
      lastSlot:{before:16383,after:16384,pending:[1,1],status:[200,503]},
      proxy:{statuses:{200:14,303:4,401:1,409:4,500:1,503:2},posts:10,forwardedPosts:10,
        requests:26,completed:26,forwarded:26,failed:0,wrongEngine:0,incomplete:0,routed,engines:routed}})
  }
  for(const a of engines)for(const b of engines)for(const phase of ['after','before'])for(const js of [true,false,null]){
    const durable=Number(phase==='after')
    const posts=2-durable,failed=Number(b==='standalone')
    const A='A-'+a,B='B-'+b
    const observed=[{path:'/',status:502,http:2,...failed?{}:{upstream:{instance:B,engine:b}}}]
    if(!durable)observed.push({path:'/',status:js?200:303,http:2,upstream:{instance:A,engine:a}})
    const statuses=js||durable?{200:16,502:1}:{200:15,303:1,502:1}
    cases.push({engines:[a,b],phase,js,hadCookie:true,committed:durable,during:durable,visible:durable,
      firstSaves:1,picks:1,effects:1,posts,observed,executions:posts,readinessRequests:3,replacementMs:8,
      notice:{by:failed?'gateway':'blood',replica:B,mime:js?'application/json':'text/html',cache:'no-store',vary:'accept'},
      blockedScripts:0,http2:17,icons:0,proxy:{requests:17,completed:17,assets:0,forwarded:17,posts,
        forwardedPosts:posts,routed:{[A]:10,[B]:7},engines:{[A]:10,[B]:7-failed},failed,incomplete:0,wrongEngine:0,statuses}})
  }
  const direct=cases.filter(row=>row.js===null),tabs=cases.filter(row=>row.js!==null)
  const receipt=verifyFirst(tabs,limits,true)
  assert.equal(receipt.posts,24)
  assert.equal(receipt.committedBeforeLoss,8)
  assert.equal(receipt.explicitResubmissions,8)
  assert.equal(verifyFirst(direct,limits).effects,8)
  assert.throws(()=>verifyFirst(direct,limits,true))
  assert.throws(()=>verifyFirst(tabs,limits))
  for(const mutate of [
    r=>r.hadCookie=false,r=>r.during--,r=>r.visible--,r=>r.committed--,r=>r.executions++,r=>r.firstSaves++,
    r=>r.observed[0].status=303,r=>r.observed.pop(),r=>r.observed[0].upstream.engine='standalone',
    r=>r.notice=undefined,r=>r.notice.by='gateway',r=>r.notice.mime='text/html',r=>r.notice.replica='A-blood',
    r=>r.notice.cache='public',r=>r.notice.vary='',
    r=>r.proxy.forwardedPosts++,r=>r.proxy.incomplete++,r=>r.proxy.statuses[200]++,r=>r.phase='before',
    r=>r.effects++,r=>r.http2--,r=>r.replacementMs=-1,r=>r.proxy.engines['B-blood']--,r=>r.js=false,
    (r,s)=>s.rolledBack[1]++,(r,s)=>s.duplicated[2]++,(r,s)=>s.retained--,(r,s)=>s.full++,
    (r,s)=>s.proxy.statuses[503]--,(r,s)=>s.writers.reverse(),(r,s)=>s.posts++,
    (r,s)=>s.lastSlot.after++,(r,s)=>s.lastSlot.status.fill(200),(r,s)=>s.lastSlot.pending.pop()
  ]){
    const [rows,capacity]=structuredClone([tabs,limits])
    mutate(rows[0],capacity[0])
    assert.throws(()=>verifyFirst(rows,capacity,true),String(mutate))
  }
})

test('account changes require both stale rejections and one confirmed current write in every browser mode',()=>{
  const rows=[]
  for(const a of engines)for(const b of engines)for(const js of [true,false]){
    const upstream={['A-'+a]:6,['B-'+b]:7}
    const statuses={200:js?14:13,409:2,404:1,...(!js&&{303:1})}
    rows.push({engines:[a,b],js,counters:[3,1,1],revisions:[0,1],readinessRequests:2,clientBlocked:js?0:2,
      upstreamPosts:[{path:'/account',instance:'B-'+b,engine:b,status:409},{path:'/account',instance:'A-'+a,engine:a,status:409},
        {path:'/account',instance:'B-'+b,engine:b,status:js?200:303}],
      submissions:3,http2:17,favicons:1,proxy:{requests:17,completed:17,forwarded:13,assets:4,posts:3,
        forwardedPosts:3,statuses,incomplete:0,failed:0,wrongEngine:0,engines:upstream,routed:{...upstream}}})
  }
  assert.deepEqual(verifySwitches(rows),{cases:8,requests:136,probes:16,submissions:24,rejected:16,committed:8,
    favicons:8,clientBlocked:8,statuses:{200:108,303:4,404:8,409:16}})
  assert.throws(()=>verifySwitches(rows.slice(1)))
  for(const mutate of [
    r=>r.js=false,r=>r.counters[2]++,r=>r.revisions.reverse(),r=>r.proxy.forwardedPosts++,
    r=>r.upstreamPosts[2].engine='standalone',r=>r.upstreamPosts[0].instance='A-blood',
    r=>r.proxy.incomplete++,r=>r.proxy.failed++,r=>r.favicons--,r=>r.http2--,r=>r.clientBlocked++,
    r=>{r.proxy.statuses[409]--;r.proxy.statuses[200]++},
    r=>{r.proxy.statuses[500]=1;r.proxy.statuses[200]--},
    r=>{r.proxy.routed['A-blood']--;r.proxy.routed['B-blood']++}
  ]){
    const sample=structuredClone(rows)
    mutate(sample[0])
    assert.throws(()=>verifySwitches(sample),String(mutate))
  }
})

test('the interrupted hour starts again but only after all completed lanes pass an identity check',()=>{
  const home=mkdtempSync(join(tmpdir(),'vessel-restart-'))
  const a='final-chrome.json',b='final-soak-blood.json',c='final-upgrade-standalone-blood.json'
  const plan=[a,b,c]
  const source={clean:true,commit:'original',sdk:'sha',mixed:true,cpu:'local'}
  const success=path=>writeFileSync(path,'done',{flag:'wx'})
  const interrupted={total:1152000,previousDue:846166,due:1118674,rate:320,issued:846166,completed:846166,unverified:0,
    overdueVisits:0,reconciliation:'verified',statuses:{200:687497,303:105779,422:52890}}
  const gap=(info=interrupted)=>Object.assign(Error('lost clock'),{
    status:1,stderr:Buffer.from('Stopped arrivals '+JSON.stringify(info)+'\nError: Arrival clock skipped over two seconds\n')
  })
  function exercise(dir,resume,action,pins=source,files=plan){
    return runLanes(dir,files,{identity:()=>pins,resume,execute(name){action(name,join(dir,name))}})
  }
  try{
    const base=mkdtempSync(join(home,'check-'))
    assert.throws(()=>exercise(base,true,()=>{}),/interruption/)
    assert.throws(()=>exercise(base,false,(name,path)=>{
      if(name===b)throw gap()
      success(path)
    }),/lost clock/)
    assert.throws(()=>exercise(base,false,()=>{}),/empty result/)
    for(const change of [{clean:false},{commit:'new'},{sdk:'different'},{mixed:false},{cpu:'other'}])
      assert.throws(()=>exercise(base,true,()=>{}, {...source,...change}),/changed|clean/)
    assert.throws(()=>exercise(base,true,()=>{},source,[a,c,b]),/plan/)
    writeFileSync(join(base,'other.log'),'stale')
    assert.throws(()=>exercise(base,true,()=>{}),/Unexpected/)
    rmSync(join(base,'other.log'))
    writeFileSync(join(base,a),'different')
    assert.throws(()=>exercise(base,true,()=>{}),/digest/)
    writeFileSync(join(base,a),'done')
    const interruptedPath=join(base,'interrupted-1.json')
    const original=readFileSync(interruptedPath,'utf8')
    for(const invalid of [null,{...interrupted,unverified:1},{...interrupted,statuses:{500:846166}},
      {...interrupted,overdueVisits:1},{...interrupted,overdueVisits:undefined},
      {...interrupted,reconciliation:'failed'},{...interrupted,reconciliation:undefined}]){
      writeFileSync(interruptedPath,JSON.stringify({...JSON.parse(original),interruption:invalid}))
      assert.throws(()=>exercise(base,true,()=>{}),/interruption evidence/)
    }
    writeFileSync(interruptedPath,original)
    const called=[]
    assert.throws(()=>exercise(base,true,(name,path)=>{
      called.push(name)
      if(name===c)throw gap()
      success(path)
    }),/lost clock/)
    exercise(base,true,(name,path)=>{called.push(name);success(path)})
    assert.deepEqual(called,[b,c,c])
    assert.throws(()=>exercise(base,true,()=>{}),/used|Unexpected/)
    for(const problem of [Error('unexplained'),gap({...interrupted,unverified:1}),gap({...interrupted,due:846167}),
      gap({...interrupted,overdueVisits:1}),gap({...interrupted,overdueVisits:undefined}),
      gap({...interrupted,previousDue:846168}),gap({...interrupted,completed:3}),gap({...interrupted,statuses:{500:846166}})]){
      const dir=mkdtempSync(join(home,'bad-'))
      assert.throws(()=>exercise(dir,false,(name,path)=>{
        if(name===b)throw problem
        success(path)
      }))
      assert.throws(()=>exercise(dir,true,()=>{}),/interruption/)
    }
    const retry=mkdtempSync(join(home,'used-'))
    assert.throws(()=>exercise(retry,false,(name,path)=>{if(name===b)throw gap();success(path)}),/lost clock/)
    assert.throws(()=>exercise(retry,true,()=>{throw Error('unexpected reply')}),/unexpected reply/)
    assert.throws(()=>exercise(retry,true,()=>{}),/used/)
  }finally{rmSync(home,{recursive:true,force:true})}
})

test('a partial batch reports verified timings and still fails with the original cause',async t=>{
  const logs=new Map()
  t.mock.method(console,'error',(kind,detail)=>logs.set(kind,detail))
  const failure=Error('The second response did not verify')
  await assert.rejects(paced({rate:100,total:3,limit:1,tails:tailTimings(),async send(index){
    if(index)throw failure
    return {status:200,mode:'read',instance:'A-blood'}
  }}),error=>error===failure)
  const stopped=JSON.parse(logs.get('Stopped arrivals'))
  assert.deepEqual([stopped.issued,stopped.completed,stopped.unverified],[2,1,1])
  assert.equal(stopped.overdueVisits,0)
  assert.deepEqual(stopped.statuses,{200:1})
  assert.ok(logs.has('Partial durations'),'Missing timing evidence from before the failure')
  const timing=JSON.parse(logs.get('Partial durations'))
  for(const key of ['scheduled','service','delay']){
    assert.equal(timing[key].count,1)
    assert.ok(timing[key].max>0)
  }
  assert.ok(timing.elapsedMs>0&&timing.wallMs>=0)
  assert.ok(timing.arrivalClock?.ticks>0,'Missing evidence of a scheduling delay')
  assert.equal(timing.tails?.longest?.service?.instance,'A-blood','Missing completed tail on failure')
  assert.equal(timing.tails.longest.scheduled.mode,'read')
  assert.equal(timing.tails.phases.original.count,1)
})

test('a rejected final clock reading reconciles the whole run without replay or restart',async t=>{
  const logs=new Map(),wall=Date.now
  t.mock.method(console,'error',(kind,detail)=>logs.set(kind,detail))
  let jump=0,reads=0,audits=0
  const failed=Error('Cannot take the closing sample')
  // The worker has its own clock. Change only this test's final sample.
  t.mock.method(Date,'now',()=>{
    if(jump===failed)throw failed
    return wall()+jump
  })
  for(const [offset,executions,expected] of [[250,1,'verified'],[-250,2,'failed'],[failed,1,'verified']]){
    logs.clear()
    const before=reads
    await assert.rejects(paced({rate:100,total:1,limit:1,tails:tailTimings(),
      async send(){
        reads++
        jump=offset
        return {status:303,mode:'shopForm',instance:'A-blood'}
      },
      reconcile(){
        audits++
        // Two warm requests and one setup request precede the measured save.
        return {verified:3,setup:1,proxy:{completed:4,forwardedPosts:1},submitted:1,executions,
          journal:0,shopEffects:1,statuses:{200:2,303:1}}
      }
    }),error=>offset===failed?error===failed:/Wall and monotonic clock disagree/.test(error.message))
    jump=0
    assert.equal(reads,before+1,'Unexpected replay after the closing sample')
    assert.equal(audits,reads,'Every rejected measurement needs one reconciliation')
    const stopped=JSON.parse(logs.get('Stopped arrivals'))
    assert.deepEqual([stopped.issued,stopped.completed,stopped.unverified],[1,1,0])
    assert.equal(stopped.previousDue,undefined)
    assert.equal(stopped.reconciliation,expected)
    assert.equal(logs.has('Reconciled partial workload'),expected==='verified')
    if(expected==='verified'){
      assert.deepEqual(JSON.parse(logs.get('Reconciled partial workload')),{
        verified:3,setup:1,proxy:4,submitted:1,forwarded:1,executions:1,shopEffects:1,journal:0,invalid:0
      })
    }
    const timing=JSON.parse(logs.get('Partial durations'))
    assert.equal(timing.scheduled.count,1)
    assert.equal(timing.tails.longest.service.mode,'shopForm')
    if(offset===failed)assert.equal(timing.wallMs,undefined)
    else assert.ok(Math.abs(timing.wallMs-timing.elapsedMs-offset)<50)
  }
})

test('a verified reply after a long session wait counts once and still fails the run',async t=>{
  const logs=new Map()
  t.mock.method(console,'error',(kind,detail)=>logs.set(kind,detail))
  let submitted=0,reconciled=0
  await assert.rejects(paced({rate:20,total:1,limit:1,tails:tailTimings(),
    async send(){
      await new Promise(resolve=>setTimeout(resolve,2050))
      submitted++
      return {status:303,mode:'shopForm',instance:'B-blood',resumedAt:now()}
    },
    inspect(){throw Error('All replies were verified')},
    reconcile(){
      reconciled++
      return {verified:1,setup:0,proxy:{completed:1,forwardedPosts:1},submitted,executions:1,
        journal:0,shopEffects:1,statuses:{303:1}}
    }
  }),/previous visit blocked dispatch for over two seconds/)
  const stopped=JSON.parse(logs.get('Stopped arrivals'))
  assert.deepEqual([stopped.issued,stopped.completed,stopped.unverified],[1,1,0])
  assert.equal(stopped.overdueVisits,1)
  assert.equal(stopped.reconciliation,'verified')
  assert.deepEqual(stopped.statuses,{303:1})
  assert.deepEqual([submitted,reconciled],[1,1])
  assert.ok(!logs.has('Unverified workload'))
  assert.equal(JSON.parse(logs.get('Reconciled partial workload')).shopEffects,1)
  const timing=JSON.parse(logs.get('Partial durations'))
  assert.equal(timing.sessionWait.count,1)
  assert.ok(timing.sessionWait.maxMs>2000)
  assert.equal(timing.tails.phases.original.count,1)
  assert.equal(timing.tails.longest.scheduled.mode,'shopForm')
  for(const key of ['scheduled','delay','service'])assert.equal(timing[key].count,1)
})

test('arrival clock counts every group of scheduled requests including delayed ticks',async()=>{
  const r=await paced({rate:400,total:40,limit:2,async send(){
    return {status:200,mode:'read'}
  }})
  const clock=r.arrivalClock
  assert.ok(clock?.ticks>0&&clock.ticks<=r.total)
  assert.ok(clock.largestBatch*clock.ticks>=r.total)
  assert.ok(clock.at>=1&&clock.at<=r.total)
  assert.ok(clock.active<=r.peak&&clock.waiting<=r.queuePeak)
  assert.ok(clock.lagMs>=0&&clock.lagMs<=r.delay.max+.002)
  assert.deepEqual(r.sessionWait,{count:0,totalMs:0,maxMs:0})
})

test('timer sampling rejects descheduled reads and genuine drift without changing either clock',()=>{
  const ticks=[0,350,351,351.25],walls=[1000,1351]
  assert.deepEqual(stamp(()=>ticks.shift(),()=>walls.shift()),{at:351.25,wall:1351,span:.25})
  let t=0
  assert.throws(()=>stamp(()=>t+=2,()=>100),/sample both clocks/)
  checkElapsed(16000,16049)
  assert.throws(()=>checkElapsed(16000,16050),/"difference":50/)
  assert.throws(()=>checkElapsed(3600000,3599640),/"difference":-360/)
  assert.throws(()=>checkElapsed(3600000,3601000),/"tolerance":360/)
})

test('short trials pair both end points and stop immediately on real wall time drift',async()=>{
  const {shortInterval}=await import('./production/clock.mjs')
  // A scheduling pause between individual clock reads would appear as a
  // 56 ms disagreement. The complete pause must remain in both durations.
  const ticks=[0,.25,12498.943,12555.25,12555.375,12555.5]
  const walls=[1000,13555,13555]
  const read=()=>stamp(()=>ticks.shift(),()=>walls.shift())
  const first=read(),last=read()
  assert.deepEqual(shortInterval(first,last),{
    start:'1970-01-01T00:00:01.000Z',finish:'1970-01-01T00:00:13.555Z',
    begin:.25,end:12555.5,elapsedMs:12555.25,wallMs:12555,samplingMs:[.25,.125]
  })
  assert.throws(()=>shortInterval(first,{at:12498.943,wall:13555,span:.1},{engine:'standalone'}),
    /clock disagree.*"elapsedMs":12498.693.*"wallMs":12555.*"engine":"standalone"/)
  for(const error of [-50,50])assert.throws(()=>shortInterval(first,{at:14000.25,wall:15000+error,span:0}),/clock disagree/)
})

test('the qualification gate refuses a stale executable, a mismatched SDK or extra browser code',()=>{
  const target='linux-x64'
  const pin=name=>({version:name,host:name+'-host',framework:{integrity:name+'-sdk'},
    runtimes:{[target]:{version:name+'-runtime'}}})
  const build=pin=>({version:pin.version,host:pin.host,sdk:pin.framework.integrity,
    runtime:pin.runtimes[target],id:'a'.repeat(16),js:'V8 fixture',executable:'a'.repeat(64),jsBytes:40,jsWire:20})
  const pins={target,current:pin('new'),previous:pin('old')}
  const report={target,builds:{A:build(pins.previous),B:build(pins.current)}}
  verifyBuilds(report,pins,true)
  assert.throws(()=>verifyBuilds(report,pins,false))
  for(const change of [{host:'old-host'},{runtime:{version:'other'}},{sdk:'old-sdk'},{jsBytes:41},{jsWire:21},{js:'QuickJS'}]){
    const copy=structuredClone(report)
    Object.assign(copy.builds.B,change)
    assert.throws(()=>verifyBuilds(copy,pins,true))
  }
})

test('paired comparisons keep order effects and flag consistent degradation',()=>{
  const run=values=>paired(values.map((n,i)=>({
    order:i%2?'BA':'AB',A:{metrics:{cost:100,rps:100}},B:{metrics:{cost:n,rps:200-n}}
  })))
  const consistent=run([108,106,107,99,108,108,95,109])
  assert.ok(consistent.cost.consistent&&consistent.rps.consistent)
  const bias=run([130,95,130,96,130,94,130,95])
  assert.ok(bias.cost.investigate&&!bias.cost.consistent)
  assert.equal(run([105,105,105,105]).cost.consistent,false)
  const tiny=run([99.9998,100,99.9999,100])
  assert.deepEqual(JSON.parse(JSON.stringify(tiny)),tiny)
})

// Deliberately synthetic input for the verifier. Never written as evidence.
test('a signed-in profile excludes warmup and groups by request order despite reversed completions',async()=>{
  const lab={report:{builds:{B:{runtime:{version:'new'}}}}}
  const server={engine:'standalone',instance:'B-standalone',build:{name:'B',embeddedId:'b'}}
  const tracks=Array.from({length:24},(_,i)=>({number:i+1,title:'Side '+(i<12?'A':'B')+' track '+(i%12+1)}))
  const list='<ol>'+tracks.map(r=>'<li>'+r.title+'</li>').join('')+'</ol>'
  const stats={forwarded:0,completed:0,posts:0,wrongEngine:0,failed:0,incomplete:0}
  const pending=[]
  let dynamic=false,interval=16
  const slots=[]
  const front={stats,send(path,{headers:{accept,cookie}}){
    if(cookie)slots.push(stats.forwarded%interval)
    const group=Math.floor(stats.forwarded++/interval)
    if(path==='/probe.txt'){
      assert.equal(cookie,undefined)
      stats.completed++
      return Promise.resolve({status:200,instance:server.instance,body:'vessel-public\n',
        headers:{'x-bless-engine':server.engine}})
    }
    const reader=cookie?'private-member-'+group:'public-listener'
    const body=accept==='text/html'?'<h1>'+reader+'</h1>'+list:JSON.stringify({data:{reader,tracks},build:'b'})
    return new Promise(resolve=>pending.push(()=>{
      stats.completed++
      resolve({status:200,instance:server.instance,body,headers:{'content-type':accept,'cache-control':'no-store',
        'x-bless-engine':server.engine,'x-bless-cache':cookie||dynamic?'fresh':'prerender',
        'server-timing':'routing;dur=0.001, ingress;dur=0.002, modules;dur=0, load;dur=0.01, handler;dur='+group}})
    }))
  }}
  const run=profiledReads(lab,front,server,9,'data-first',16)
  const done=Promise.all(Array.from({length:144},()=>run.next()))
  for(const release of pending.reverse())release()
  await done
  const result=run.verify()
  for(const mode of ['privateHtml','privateData']){
    const row=result.profile[mode]
    assert.equal(row.count,8)
    assert.equal(row.first.handler.p50,1)
    assert.equal(row.last.handler.p50,7)
    assert.equal(row.load.count,8)
    assert.equal(row.slowestPercent.count,1)
    assert.equal(row.ingress.p50,.002)
    assert.equal(row.routing.p95,.001)
    assert.equal(row.render,undefined)
  }
  pending.length=stats.forwarded=stats.completed=0
  const gap=profiledReads(lab,front,server,9,'file-gaps',16)
  const tasks=Promise.all(Array.from({length:144},()=>gap.next()))
  for(const release of pending.reverse())release()
  await tasks
  const checks=gap.verify()
  assert.deepEqual(checks.counts,{publicFile:126,privateHtml:9,privateData:9})
  assert.equal(checks.live,18)
  assert.equal(checks.prerendered,0)
  assert.equal(checks.profile.privateHtml.count,8)
  for(const probe of ['varied','dynamic']){
    dynamic=probe==='dynamic'
    slots.length=pending.length=stats.forwarded=stats.completed=0
    const mixed=profiledReads(lab,front,server,64,probe,0)
    const all=Promise.all(Array.from({length:1024},()=>mixed.next()))
    for(const release of pending.reverse())release()
    await all
    const receipt=mixed.verify()
    assert.equal(receipt.prerendered,dynamic?0:896)
    assert.equal(receipt.identities,64)
    assert.deepEqual(receipt.counts,{publicHtml:448,publicData:448,privateHtml:64,privateData:64})
    const ordered=new Set()
    for(let i=0;i<128;i+=2){
      const pair=slots.slice(i,i+2)
      assert.ok(pair[0]%2!==pair[1]%2)
      ordered.add(pair.join(','))
    }
    assert.equal(ordered.size,dynamic?1:64)
    const {privateHtml,privateData}=receipt.profile
    if(dynamic){
      assert.equal(privateHtml.byPublicGap,undefined)
      assert.equal(privateData.byPublicGap,undefined)
    }else{
      // All 128 signed slots in arrival order. The handler returns the
      // group index in this test, so a grouping error changes the median.
      for(const [row,expected] of [
        [privateHtml,{adjacent:[8,40],oneToThree:[8,21],fourToSeven:[16,26],eightOrMore:[32,29]}],
        [privateData,{first:[1,0],adjacent:[8,36],oneToThree:[8,34],fourToSeven:[27,29],eightOrMore:[20,39]}]
      ]){
        const actual=Object.fromEntries(Object.entries(row.byPublicGap).map(([key,r])=>[key,[r.count,r.handler.p50]]))
        assert.deepEqual(actual,expected)
        for(const [key,r] of Object.entries(row.byPublicGap)){
          if(key==='first')assert.equal(r.sinceSignedMs,undefined)
          else{
            assert.equal(r.sinceSignedMs.count,r.count)
            assert.ok(r.sinceSignedMs.p50>=0)
          }
        }
      }
    }
  }
  for(interval of [4,8,32]){
    dynamic=false
    slots.length=pending.length=stats.forwarded=stats.completed=0
    const check=profiledReads(lab,front,server,8,'opt-in',interval,interval)
    const all=Promise.all(Array.from({length:interval*8},()=>check.next()))
    for(const release of pending.reverse())release()
    await all
    const result=check.verify()
    assert.equal(result.identities,8)
    assert.equal(result.prerendered,(interval-2)*8)
    assert.equal(result.profile.privateHtml.count,7)
    assert.equal(result.profile.privateData.count,7)
    assert.deepEqual(slots,Array.from({length:16},(_,i)=>interval-2+i%2))
  }
})

test('only the opt-in comparison can change the interval between signed pairs',()=>{
  for(const [mode,probe,interval] of [
    ['soak',null,8],['compare','dynamic',8],['compare','opt-in',2],
    ['compare','opt-in',5],['compare','opt-in',12],['compare','opt-in','NaN']
  ]){
    const args=['tests/production/load.mjs','--mode',mode,'--signed-interval',String(interval),'--rate','800',
      '--output',join(tmpdir(),'vessel-invalid-interval-'+process.pid+'.json')]
    if(probe)args.push('--mix','public','--probe',probe)
    const r=spawnSync(process.execPath,args,{encoding:'utf8',timeout:5000})
    assert.equal(r.status,1)
    assert.match(r.stderr,/Only the opt-in diagnostic|Use an even interval/)
    assert.doesNotMatch(r.stdout,/Starting/)
  }
})

test('launch-order controls cannot claim an upgrade or replace a release comparison',()=>{
  for(const [args,reason] of [
    [['--from','older.tgz'],/Omit --from when comparing two launches/],
    [['--probe','account'],/Only compare mode supports probes/],
    [['--signed-interval','16'],/Only the opt-in diagnostic/],
    [['--cooldown','10'],/only applies to a soak/],
    [['--cycles','12'],/only applies to a soak/],
    [['--idle','3'],/Wait for proxy and listener idle deadlines/]
  ]){
    const command=['tests/production/load.mjs','--mode','control','--output',
      join(tmpdir(),'vessel-invalid-control-'+process.pid+'.json'),...args]
    const r=spawnSync(process.execPath,command,{encoding:'utf8',timeout:5000})
    assert.equal(r.status,1)
    assert.match(r.stderr,reason)
    assert.doesNotMatch(r.stdout,/Starting/)
  }
  const config={mode:'control',engine:'blood',peer:'blood',mix:'shop',rounds:16,seconds:16,
    rate:800,warm:4,users:640,idle:11,limit:64}
  assert.throws(()=>verifyComparison({config,result:{}},'blood','shop'),/balanced qualification plan/)
})

test('the matched control must use one exact candidate and cannot replace a release comparison',()=>{
  const config={mode:'control',engine:'standalone',peer:'standalone',mix:'shop',rounds:16,
    seconds:16,rate:800,warm:4,users:640,idle:11,limit:64}
  const build={version:'new',sdk:'sdk',executable:'file'}
  const all={config,builds:{A:build,B:build},qualifies:false,result:{pairs:[]}}
  assert.throws(()=>verifyControl({...all,qualifies:true}),/diagnostic/)
  assert.throws(()=>verifyControl({...all,live:{}}),/live/)
  for(const key of ['version','sdk','executable']){
    const builds={A:build,B:{...build,[key]:'different'}}
    assert.throws(()=>verifyControl({...all,builds}),/identical/)
  }
  const relabel={...all,config:{...config,mode:'compare'}}
  assert.throws(()=>verifyControl(relabel),/control/)
  assert.throws(()=>verifyComparison(relabel,'standalone','shop'),/control/)
  delete relabel.qualifies
  assert.throws(()=>verifyComparison(relabel,'standalone','shop'),/different/)
  assert.throws(()=>verifyControl({...all,config:{...config,rate:799}}),/balanced/)
  assert.throws(()=>verifyControl(all),/pairs/)
})

test('the control binds the workload, machine and candidate bytes, allowing independent compile times',()=>{
  const machine={os:'darwin',arch:'arm64',node:'node',commit:'c'.repeat(40)}
  const runtime={hostSha256:'host'}
  const B={runtime,host:'host',sdk:'candidate',executable:'b'.repeat(64),buildMs:100,regularBuildMs:90}
  const config={engine:'standalone',mode:'compare',mix:'shop',rate:800}
  const release={machine,runtime,target:'darwin-arm64',node:'node',config,builds:{
    A:{sdk:'previous',executable:'a'.repeat(64)},B}}
  const second={...B,buildMs:121,regularBuildMs:77}
  const control={...release,config:{...config,mode:'control'},builds:{A:second,B:second}}
  matchRuns(release,control)
  for(const change of [
    r=>r.machine.commit='0'.repeat(40),r=>r.config.engine='blood',r=>r.config.rate++,
    r=>r.builds.B.sdk='other',r=>r.builds.B.executable='d'.repeat(64),r=>r.target='linux-arm64'
  ]){
    const copy=structuredClone(control)
    change(copy)
    assert.throws(()=>matchRuns(release,copy),assert.AssertionError)
  }
})

test('the control checks the recorded launch order, including warmup and the final request',()=>{
  const start=t=>new Date(1000+t).toISOString()
  const phase=t=>({start:start(t),wallMs:50,scheduled:{p99:4},service:{p99:3},delay:{p99:1}})
  const at=t=>({warmup:phase(t),measured:phase(t+50)})
  const result={pairs:[{order:'AB',A:at(0),B:at(100)},{order:'BA',B:at(200),A:at(300)}]}
  const {rows,start:first}=launches({result,finished:start(400)})
  assert.equal(first,Date.parse(start(0)))
  assert.deepEqual(rows.map(r=>r.name),['A','B','B','A'])
  assert.equal(rows[2].driverP99,1)
  assert.equal(rows[2].serviceP99,3)
  assert.throws(()=>launches({result,finished:start(399)}),/timeline/)
  result.pairs[1].B.warmup.start=start(199)
  assert.throws(()=>launches({result,finished:start(400)}),/overlap/)
})

test('shop launches include reservations before warmup in both launch orders',()=>{
  const start=t=>new Date(1000+t).toISOString()
  const phase=t=>({start:start(t),wallMs:50,scheduled:{p99:4},service:{p99:3},delay:{p99:1}})
  const at=t=>({checks:{opening:phase(t)},warmup:phase(t+50),measured:phase(t+100)})
  for(const order of ['AB','BA']){
    const pair={order,[order[0]]:at(0),[order[1]]:at(150)}
    const report={result:{pairs:[pair]},finished:start(300)}
    assert.equal(launches(report).start,Date.parse(start(0)))
    pair[order[1]].checks.opening.start=start(149)
    assert.throws(()=>launches(report),/overlap/)
  }
})

test('clean builds must balance both orders and reproduce each complete executable',()=>{
  const builds={A:{id:'a',embeddedId:'a',executable:'first'},B:{id:'b',embeddedId:'b',executable:'second'}}
  let tick=0
  const pairs=Array.from({length:16},(_,i)=>{
    const order=i%2?'BA':'AB'
    const commands=i%4<2?['regular','standalone']:['standalone','regular']
    const pair={order,commands}
    for(const name of order){
      const row=pair[name]={metrics:{}}
      for(const mode of commands){
        row.metrics[mode+'Ms']=200
        row[mode]={start:'2000-01-01T00:00:00.000Z',finish:'2000-01-01T00:00:00.200Z',
          samplingMs:[0,.25],wall:200,id:builds[name].id,begin:tick,end:tick+200}
        tick+=210
      }
      Object.assign(row.standalone,{bytes:1000,executable:builds[name].executable})
    }
    return pair
  })
  const good={pairs,builds,summary:paired(pairs)}
  assert.equal(verifyBuildTimings(good).pairs,16)
  for(const invalid of [
    p=>{p.order='AB'},p=>p.commands.reverse(),p=>p.A.metrics.regularMs++,
    p=>p.B.standalone.bytes--,p=>{p.B.standalone.executable=p.A.standalone.executable},
    p=>{p.B.regular.wall=0},p=>{p.B.regular.id=p.A.regular.id},
    p=>p.A.regular.samplingMs[0]=1.1,p=>delete p.A.regular.finish,p=>p.A.regular.samplingMs.pop()
  ]){
    const copy=structuredClone(good)
    invalid(copy.pairs[5])
    assert.throws(()=>verifyBuildTimings(copy),String(invalid))
  }
})

test('the release gate cannot substitute a short pilot or a run without the idle check',()=>{
  const plan={mode:'compare',engine:'blood',peer:'blood',mix:'shop',rounds:16,seconds:16,rate:800,warm:4,
    users:640,idle:11,limit:64}
  for(const change of [{rate:160},{seconds:4},{rounds:6},{idle:undefined},{warm:1},{users:64},
    {limit:640},{peer:'standalone'}]){
    const config={...plan,...change}
    const report={config,result:{pairs:Array(config.rounds).fill({})}}
    assert.throws(()=>verifyComparison(report,'blood','shop'),/qualification plan/,JSON.stringify(change))
  }
})

test('the standalone subset keeps every applicable blocker and cannot promote a build',()=>{
  const summary={engines:{blood:{blocked:[],watch:['public/msP99']},
    standalone:{blocked:['public/privateHtml/p50'],watch:['public/msP99','build']}},
    upgrades:{'upgrade-blood-standalone':{},'upgrade-standalone-blood':{}}}
  const probe={investigate:['msP99'],consistent:[]}
  const read=()=>scopes(summary,probe)
  const result=read()
  assert.deepEqual(result.default,{beta:'unverified',blocked:[],watch:['public/msP99']})
  assert.equal(result.standalone.beta,'blocked')
  assert.deepEqual(result.standaloneLive,{beta:'unverified',blocked:[],watch:['build','live/msP99']})
  for(const key of ['shop/form','build','overload/recoveryMs','review retained memory trend']){
    summary.engines.standalone.blocked.push(key)
    assert.deepEqual(read().standaloneLive.blocked,[key])
    summary.engines.standalone.blocked.pop()
  }
  probe.consistent.push('msP99')
  assert.deepEqual(read().standaloneLive,{beta:'blocked',blocked:['live/msP99'],watch:['build']})
  assert.deepEqual(read().standalone,result.standalone)
  summary.upgrades['upgrade-blood-standalone'].memoryReview=true
  for(const {blocked} of Object.values(read()))assert.ok(blocked.includes('upgrade-blood-standalone/memory'))
  delete summary.upgrades['upgrade-standalone-blood']
  assert.throws(read,/upgrade-standalone-blood/)
})

test('the standalone live check requires a verified executable and cannot replace a snapshot comparison',()=>{
  const report={config:{mode:'compare',engine:'standalone',mix:'public',delivery:'live'},result:{},
    target:'linux-arm64',live:{source:'a'.repeat(64)},
    builds:{A:{sdk:'a',version:'0.2.0-alpha.21',runtime:{version:'0.2.0-alpha.3'}},B:{sdk:'b',version:'new',host:'host',
      verified:{target:'linux-arm64',verified:true,build:'next',version:'new',sha256:'bin',hostSha256:'host',
        bytes:42,prerendered:0,prerenderDisabled:true,runtime:'current'},
      executable:'bin',executableBytes:42,embeddedId:'next',runtime:{version:'current',hostSha256:'host'}}}}
  assert.throws(()=>verifyComparison(report,'standalone','public'),/separate/)
  assert.throws(()=>verifyLiveComparison(report),/full balanced qualification plan/)
  for(const change of [
    r=>r.builds.A.version='0.2.0-alpha.32',r=>r.builds.A.runtime.version='0.2.0-alpha.5',
    r=>r.builds.A.runtime.version='unknown',r=>r.builds.A.runtime.hostSha256='new',
    r=>r.builds.B.verified.prerendered=1,r=>r.builds.B.verified.verified=false,r=>r.builds.B.verified.build='old',
    r=>r.builds.B.runtime.version='other',r=>r.builds.B.host='unknown',r=>r.builds.A.sdk='b',
    r=>r.builds.B.executable='old',r=>r.target='linux-x64',r=>r.live.source='invalid'
  ]){
    const copy=structuredClone(report)
    change(copy)
    assert.throws(()=>verifyLiveComparison(copy),e=>
      e instanceof assert.AssertionError&&!e.message.includes('qualification plan'))
  }
})

test('the prerender experiment cannot compare different packages or count as a release comparison',async()=>{
  const live={name:'A',title:'Live'},snapshot={name:'B',title:'Live'}
  const config={mode:'compare',engine:'standalone',peer:'standalone',mix:'public',probe:'opt-in',
    seconds:16,warm:4,rate:800,rounds:16,users:640,idle:11,limit:64}
  const info={sdk:'only-sdk',host:'only-host',version:'same',runtime:{version:'0.2.0-alpha.4'},
    jsBytes:31,jsWire:26,executable:'opted-in'}
  for(const change of [
    {sdk:'other'},{host:'old'},{version:'old'},{runtime:{version:'0.2.0-alpha.3'}},{jsBytes:32},{jsWire:27},
    {executable:'opted-in'}
  ]){
    const builds={A:{...info,executable:'live',...change},B:info}
    const lab={builds:{A:live,B:snapshot},report:{builds}}
    await assert.rejects(comparePrerender(lab,null,null,config),e=>e.code==='ERR_ASSERTION')
  }
  assert.throws(()=>verifyComparison({config,result:{pairs:Array(16).fill({})}},'standalone','public'),/diagnostic/)
})

function fixture(){
  const config={engine:'blood',peer:'blood',mode:'soak',mix:'shop',seconds:3600,warm:5,rate:320,cycles:100,users:10000,limit:64}
  const statuses=n=>({200:13*n/16,303:2*n/16,422:n/16})
  const counts=n=>Object.fromEntries(['shopForm','accountData','saved','nativeForm','health','accountHtml','publicFile','detail',
    'enhancedForm','identity','shopHtml','invalidForm','browserAsset','homeData'].map(key=>
      [key,n/(['saved','accountData'].includes(key)?8:16)]))
  const period=seconds=>{
    const total=320*seconds
    const series={count:total,p50:1,p95:2,p99:3,p999:3,p9999:3,max:5,mean:1.2}
    const start=seconds===5?'2000-01-01T00:01:00Z':seconds===3600?'2000-01-01T00:02:00Z':'2000-01-01T00:00:00Z'
    return {rate:320,total,limit:64,peak:4,queuePeak:2,start,statuses:statuses(total),
      arrivalClock:{ticks:total,largestBatch:1,lagMs:.001,at:1,active:0,waiting:0},
      sessionWait:{count:0,totalMs:0,maxMs:0},
      elapsedMs:seconds*1000,wallMs:seconds*1000,samplingMs:[0,0],rps:320,scheduled:series,service:series,delay:series,
      byWork:Object.fromEntries(Object.entries(counts(total)).map(([key,count])=>[key,{...series,count}]))}
  }
  const sample={pids:[1,2],fds:12,rssMiB:80,cpuMs:12}
  const server={startupMs:1,readyMs:1,shutdownMs:1,metrics:null}
  const n=3605*320
  const traffic={'A-blood':540000+10000+1500,'B-blood':540000}
  const proxy={wrongEngine:0,failed:0,incomplete:0,completed:n+10000,requests:n+10000,assets:n/16,forwarded:n+10000-n/16,peak:4,
    posts:n/4,forwardedPosts:n/4,statuses:{...statuses(n),200:13*n/16+10000},engines:traffic,routed:traffic}
  const opening=period(10000/320)
  opening.statuses={200:10000}
  opening.byWork={reserve:{...opening.scheduled}}
  const checks={verified:n,setup:10000,opening,preparedSessions:10000,firstSaves:10000,
    identities:10000,shopSessions:10000,counts:counts(n),statuses:statuses(n),
    journal:n/8,shopEffects:n/16,submitted:n/4,forwarded:n/4,executions:n/4,proxy}
  const observations=Array.from({length:100},(_,i)=>({rotation:i+1,begin:sample,end:sample,stable:sample,
    original:[2999,0],forward:[1500,1500],upgraded:[0,3000],rollback:[900,900],pending:1,drainMs:1,server,
    write:{instance:'B-blood',path:i%2?'/account':'/',status:303,post:2700+2880*i,assignment:5400*(i+1)}}))
  const measured=period(3600)
  const sampleA={rotation:0,phase:'original',active:1,index:0,mode:'shopForm',status:303,instance:'A-blood',scheduled:5,delay:1,service:4}
  const sampleB={...sampleA,index:1,mode:'detail',status:200,delay:3,service:2}
  const warmup=period(5)
  for(const phase of [opening,warmup,measured]){
    const event=b=>phase===opening?{...b,mode:'reserve',status:200}:b
    phase.tails={phases:{original:{count:phase.total,ms10:0,ms50:0,ms100:0,ms500:0}},slow:{},
      longest:{scheduled:event(sampleA),service:event(sampleA),delay:event(sampleB)}}
    phase.service={...phase.service,max:4}
    phase.delay={...phase.delay,max:3}
  }
  return {config,result:{checks,engine:'blood',peer:'blood',cycles:100,users:10000,warmup,measured,before:sample,
    retainedFdDelta:0,retainedRssDelta:0,
    after:{...sample,cpuMs:115212},retained:{...sample,cpuMs:115213},idleMs:12000,observations,tail:[100,0],readinessRequests:101,server,
    cpuUsPerRequest:100,timedCpuMs:115200}}
}

test('missing resource samples or a shifted warmup cannot hide a regression',()=>{
  const good=fixture()
  const accepted=[]
  for(const edit of [
    row=>delete row.observations[12].stable.rssMiB,
    row=>row.observations[22].stable={...row.before,cpuMs:0},
    row=>row.retained.fds=-1,
    row=>row.retainedRssDelta=-1,
    row=>row.measured.start=row.warmup.start,
    row=>row.warmup.start=row.checks.opening.start,
    row=>row.measured.peak=2.5,
    row=>row.checks.proxy.peak=0,
    row=>delete row.warmup.scheduled.p999,
    row=>delete row.warmup.tails,
    row=>row.checks.opening.tails.longest.service.status=303,
    row=>row.measured.tails.slow={saved:{count:1}},
    row=>{
      row.warmup.statuses[200]++
      row.warmup.statuses[303]--
      row.measured.statuses[303]++
      row.measured.statuses[200]--
    }
  ]){
    const next=structuredClone(good)
    edit(next.result)
    try{verifySoak(next,'blood')}catch(error){assert.ok(error instanceof assert.AssertionError);continue}
    accepted.push(String(edit))
  }
  assert.deepEqual(accepted,[])
})

test('soak evidence must reconcile requests, forms, effects, sessions, timing and every traffic switch',()=>{
  const good=fixture()
  assert.equal(verifySoak(good,'blood').memoryReview,false)
  assert.equal(verifySoak(good,'blood').withdrawalsInFlight,100)
  for(const mutate of [
    r=>r.observations[5].pending=0,r=>r.observations[5].drainMs=0,
    r=>delete r.observations[5].write,r=>r.observations[5].write.post=r.observations[4].write.post,
    r=>r.observations[5].write.assignment-=900,r=>r.observations[5].write.assignment++,
    r=>r.observations[5].write.path='/',r=>r.observations[5].write.status=422,
    r=>r.observations[5].write.instance='A-blood',
    r=>delete r.measured.tails,r=>r.measured.tails.phases.original.count--,
    r=>r.measured.scheduled.p9999=10,r=>r.measured.scheduled.p999=1,r=>r.measured.delay.max=12,
    r=>r.measured.tails.phases.original.ms500++,r=>r.measured.tails.longest.service.delay++,
    r=>r.measured.tails.longest.delay.status=502,r=>r.measured.tails.longest.delay.mode='homeData',
    r=>r.measured.tails.longest.scheduled.instance='B-standalone',r=>r.measured.tails.longest.scheduled.active=5,
    (r,c)=>{c.seconds=600},r=>r.measured.total--,r=>r.checks.shopSessions--,
    r=>r.checks.setup--,r=>r.checks.preparedSessions--,r=>r.checks.firstSaves--,
    r=>r.checks.opening.byWork.reserve.p95++,r=>r.checks.opening.wallMs+=200,
    r=>r.checks.proxy.wrongEngine++,r=>r.checks.proxy.incomplete++,r=>r.checks.proxy.forwardedPosts++,
    r=>r.checks.executions++,r=>r.checks.shopEffects--,r=>r.checks.journal--,r=>r.checks.statuses[200]--,
    r=>{r.measured.byWork.saved.count++;r.measured.byWork.homeData.count--},
    r=>{r.measured.byWork.saved.p95=0},r=>{r.warmup.byWork.identity.p99=1000},
    r=>{r.measured.wallMs+=360},
    r=>delete r.measured.arrivalClock,r=>r.measured.arrivalClock.ticks--,r=>r.measured.arrivalClock.largestBatch++,
    r=>delete r.measured.sessionWait,r=>r.measured.sessionWait.maxMs=5,r=>r.measured.sessionWait.count=-1,
    r=>r.measured.sessionWait={count:1,totalMs:250,maxMs:250},
    r=>r.measured.sessionWait={count:1,totalMs:2,maxMs:1},
    r=>r.checks.opening.sessionWait={count:1,totalMs:.1,maxMs:.1},
    r=>r.warmup.arrivalClock.active=9,r=>r.measured.arrivalClock.at=0,r=>r.measured.arrivalClock.waiting=50,
    r=>r.checks.opening.arrivalClock.lagMs=500,
    r=>{r.checks.proxy.engines['A-blood']--;r.checks.proxy.engines['B-blood']++},
    r=>r.measured.wallMs+=1000,r=>r.measured.samplingMs[1]=300,r=>r.measured.scheduled.count--,r=>r.observations.pop(),
    r=>{r.observations[50].rollback=[1800,0]},r=>{r.retained={...r.retained,fds:120}}
  ]){
    const report=structuredClone(good)
    mutate(report.result,report.config)
    assert.throws(()=>verifySoak(report,'blood'),String(mutate))
  }
  const grown=fixture()
  for(const row of grown.result.observations.slice(-25))row.stable={...row.stable,rssMiB:160}
  assert.ok(verifySoak(grown,'blood').memoryReview)
})

test('hourly upgrades distinguish the retiring engine from the new one and inspect the right worker',()=>{
  const upgrade=fixture()
  upgrade.result.peer=upgrade.config.peer='standalone'
  const {proxy}=upgrade.result.checks
  proxy.engines['B-standalone']=proxy.engines['B-blood']
  delete proxy.engines['B-blood']
  for(const row of upgrade.result.observations){
    row.write.instance='B-standalone'
    row.server={...row.server,metrics:{samples:3,heapPeak:256,queuePeak:0,errors:0,timeouts:0,
      faults:0,dbBusy:0,refused:0,final:{active:0,queued:0,bytes:0}}}
    row.begin={pids:[3],cpuMs:10,rssMiB:40,fds:12}
    row.end={pids:[3],cpuMs:10,rssMiB:42,fds:12}
  }
  assert.equal(verifySoak(upgrade,'blood','standalone').cycles,100)
  assert.throws(()=>verifySoak(upgrade,'blood'))
  assert.throws(()=>verifySoak(upgrade,'standalone','blood'))
  upgrade.result.observations[18].server.metrics.refused=1
  assert.throws(()=>verifySoak(upgrade,'blood','standalone'),/refused/)
})

test('the local report keeps omitted upgrades, measured costs and blocking decisions visible',()=>{
  const run=verifySoak(fixture(),'blood')
  const value={previous:10,candidate:11,deltaPct:10,worse:14,costByOrder:[8,11],investigate:true,consistent:true}
  const ok={...value,candidate:10,deltaPct:0,investigate:false,consistent:false}
  const summary={readyMs:ok,shutdownMs:ok,idleRssMiB:ok,msP50:ok,msP95:ok,msP99:ok,cpuUsPerRequest:ok}
  const first={firstReadyMs:12,heldVisits:2,maxWaitMs:87}
  const shop={summary,totals:{A:first,B:first}}
  const overload={rounds:1,samples:[{A:{protectedRejects:0,burst:{503:32}},B:{protectedRejects:32,burst:{503:32}}}],
    summary:{recovery32Ms:ok,recoveryP95:ok,concurrentP95:ok}}
  const blood={shop,public:shop,overload,soak:run,watch:[],blocked:[]}
  const standalone={...blood,public:{...shop,workPairs:{'privateData/p95':value}},
    soak:{...run,engine:'standalone',peer:'standalone'},blocked:['public/privateData/p95']}
  const report={machine:{cpu:'CPU'},target:'test',node:'test',engines:{blood,standalone},
    archives:{previous:{version:'A'},current:{version:'B'}},
    builds:{summary:{regularMs:ok,standaloneMs:ok},bytes:{A:20,B:20}},browsers:{}}
  const text=reportMarkdown(report)
  assert.match(text,/Worst arrival lag/)
  assert.match(text,/Visits held for an earlier reply/)
  assert.match(text,/2 \/ 2 \| 87 \/ 87/)
  assert.match(text,/Default \| Passed/)
  assert.match(text,/Standalone \| Blocked/)
  assert.match(text,/privateData\/p95 \| 10 to 11 \(\+10%\) \| 14 \/ 16 \| \+8% \/ \+11% \| Block/)
  assert.match(text,/0 \/ 32 \| 32 \/ 32/)
  assert.match(text,/Paused p95 ms/)
  assert.match(text,/Worst burst p99 ms/)
  assert.match(text,/upgrades were omitted/)
  assert.doesNotMatch(text,/undefined|NaN/)
  report.upgrades={one:{...run,peer:'standalone',memoryReview:true},two:{...run,engine:'standalone'}}
  assert.match(reportMarkdown(report),/Blocked\*\* pending retained memory review for Default to Standalone/)
  assert.doesNotMatch(reportMarkdown(report),/upgrades were omitted/)
})

test('soak gate independently checks the distribution, split, CPU and queue receipts',()=>{
  for(const mutate of [
    r=>{r.checks.counts.saved--;r.checks.counts.accountData++
      r.measured.byWork.saved.count--;r.measured.byWork.accountData.count++},
    r=>{const x=r.observations[5];x.forward=[300,2700];x.rollback=[2100,-300]},
    r=>{const x=r.observations[4];x.forward=[700,2300];x.rollback=[1700,100]},
    r=>{r.timedCpuMs/=2;r.cpuUsPerRequest/=2},
    r=>{r.observations[3].end={...r.before,cpuMs:0}},
    r=>{r.observations[1].pending=-1},
    r=>{r.observations[1].drainMs=-1}
  ]){
    const report=fixture()
    mutate(report.result)
    assert.throws(()=>verifySoak(report,'blood'),String(mutate))
  }
})
