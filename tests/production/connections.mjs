// Compare the same packed shop releases at equal socket counts. Keep this
// diagnostic separate from the original fixed-rate measurements and verdict.
import assert from 'node:assert/strict'
import { liveOnlyBaseline } from './baseline.mjs'
import {existsSync,mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {parseArgs} from 'node:util'
import {snapshot} from '../../bench/system.mjs'
import {digest,eventually,json,root} from '../support.mjs'
import {verifyComparison,verifyWorker} from './audit.mjs'
import {paired} from './compare.mjs'
import {defaultProbe,prepare,replica} from './lab.mjs'
import {meter,now,round} from './measure.mjs'
import {certificate,proxy} from './proxy.mjs'
import {publicReads} from './public.mjs'
import {stop} from './soak.mjs'

const widths=[1,4,8,16,32]
const {values:{from,output,check,comparison,cycles:count}}=parseArgs({options:{
  from:{type:'string'},output:{type:'string'},check:{type:'string'},comparison:{type:'string'},
  cycles:{type:'string',default:'4'}
}})
const cycles=Number(count)
assert.ok(from&&comparison&&Number.isSafeInteger(cycles)&&cycles>0&&cycles<=16)
assert.ok(!!check!==!!output,'Choose --output for a fresh trial or --check for one saved report')
const input=json(comparison),{engine,mix}=input.config
assert.equal(mix,'public')
assert.ok(['blood','standalone'].includes(engine))
const cost=verifyComparison(input,engine,mix)
const receipt=join(root,'.work/npm-release/receipt.json')
const pack=json(receipt)
assert.equal(pack.commit,input.machine.commit)
assert.equal(pack.release.framework.integrity,input.builds.B.sdk)

// A phase covers HTML and navigation on every connection. The same
// reader checks as the fixed-rate benchmark validate each response.
async function wave(lab,front,server,width,personal){
  const before={...front.stats}
  const group={send:front.send,get stats(){
    return Object.fromEntries(['forwarded','completed','incomplete','failed','wrongEngine','posts']
      .map(key=>[key,front.stats[key]-before[key]]))
  }}
  const total=width*4
  const phase=publicReads(lab,group,server,width,{signedInterval:personal?2:total+2})
  await Promise.all(Array.from({length:total},phase.next))
  await eventually(()=>front.stats.completed===before.completed+total&&!front.inflight)
  const state=phase.verify()
  assert.equal(state.verified,total)
  return {counts:state.counts,verified:state.verified,identities:state.identities,prerendered:state.prerendered}
}

async function visit(lab,tls,width,name){
  // The anonymous health check and /notes never open a database. Give
  // each process a unique metrics directory and prove it stayed read-only.
  const folder=mkdtempSync(join(lab.home,'sockets-'))
  const store={folder,env:Object.fromEntries(['BLESS_SHOP_DB','VESSEL_SHOP_DB','TRIAL_DB','TRIAL_GATE','TRIAL_MARKERS']
    .map(key=>[key,join(folder,key+'.sqlite')]))}
  const front=await proxy(tls,lab.assets,{capacity:width})
  let server
  try{
    server=await replica(lab.builds[name],engine,store,front.origin,{metrics:'workers'})
    front.route(server)
    const observe=()=>{
      const {processes,fds}=snapshot(server.pid,join(lab.home,'meter'))
      assert.equal(processes[0][0],server.pid)
      return {pids:processes.map(r=>r[0]),roles:processes.map(r=>r[3]),fds,connections:front.connections()}
    }
    // Let the launcher's direct health check expire before counting.
    const start=now()
    await wait(11000)
    const empty=observe()
    const beforeMs=round(now()-start)
    const anonymous=await wave(lab,front,server,width,false)
    const shared=observe()
    const signed=await wave(lab,front,server,width,true)
    const live=observe()
    const again=await wave(lab,front,server,width,false)
    const reused=observe()
    front.route()
    const end=now()
    await wait(11000)
    const idle=observe()
    const afterMs=round(now()-end)
    const exit=await stop(server)
    server=undefined
    assert.deepEqual(readdirSync(folder),engine==='blood'?[]:[name+'-standalone.metrics'])
    const metrics={shared:shared.fds,live:live.fds,reused:reused.fds,idle:idle.fds}
    return {name,width,empty,shared,live,reused,idle,beforeMs,afterMs,
      anonymous,signed,again,exit,metrics,proxy:front.stats}
  }finally{
    try{await front.close()}finally{try{await server?.close()}finally{rmSync(folder,{recursive:true,force:true})}}
  }
}

function verify(row,width,name){
  assert.equal(row.name,name)
  assert.equal(row.width,width)
  verifyWorker(row.exit,engine)
  assert.ok(row.beforeMs>=10900&&row.afterMs>=10900)
  const {anonymous,signed,again,proxy:p,empty,shared,live,reused,idle}=row
  const each=width*4
  const legacy=engine==='standalone'&&name==='A'&&liveOnlyBaseline(input.builds.A)
  assert.deepEqual(anonymous,{counts:{publicHtml:each/2,publicData:each/2},verified:each,
    identities:0,prerendered:legacy?0:each})
  assert.deepEqual(again,anonymous)
  assert.deepEqual(signed,{counts:{privateHtml:each/2,privateData:each/2},verified:each,
    identities:width,prerendered:0})
  assert.equal(p.completed,each*3)
  assert.equal(p.failed+p.wrongEngine+p.incomplete+p.posts+p.assets,0)
  assert.equal(p.requests,p.completed)
  assert.equal(p.forwarded,p.completed)
  assert.deepEqual(p.statuses,{200:p.completed})
  assert.deepEqual(p.engines,{[name+'-'+engine]:p.completed})
  assert.deepEqual(p.routed,p.engines)
  for(const sample of [empty,shared,live,reused,idle]){
    assert.deepEqual(sample.pids,empty.pids)
    assert.equal(sample.pids.length,engine==='blood'?2:1)
    assert.equal(new Set(sample.pids).size,sample.pids.length)
    assert.ok(sample.pids.every(n=>Number.isSafeInteger(n)&&n>0))
    assert.equal(sample.roles.length,sample.pids.length)
    assert.ok(sample.roles.every(n=>Number.isSafeInteger(n)&&n>0))
    assert.equal(sample.fds,sample.roles.reduce((a,b)=>a+b,0))
    const connected=sample!==empty&&sample!==idle
    assert.deepEqual(sample.connections,{used:0,free:connected?width:0})
  }
  assert.deepEqual(row.metrics,{shared:shared.fds,live:live.fds,reused:reused.fds,idle:idle.fds})
  // Test the connection model directly. Only Blood plus Node needs a
  // two-ended renderer link. The socket must disappear after cooldown.
  const linked=engine==='blood'?[2*width,width]:[width]
  const delta=sample=>sample.roles.map((n,i)=>n-empty.roles[i])
  assert.deepEqual(delta(shared),engine==='blood'?[width,0]:[width])
  assert.deepEqual(delta(live),linked)
  assert.deepEqual(delta(reused),linked)
  assert.deepEqual(idle.roles,empty.roles)
}

function inspect(record){
  assert.equal(record.qualifies,false)
  assert.equal(record.engine,engine)
  assert.equal(record.source,digest(comparison))
  assert.equal(record.receipt,digest(receipt))
  assert.equal(record.previous,digest(from))
  const {commit,...machine}=record.machine
  const {commit:source,...expected}=input.machine
  assert.equal(source,pack.commit)
  assert.match(commit,/^[a-f0-9]{40}$/)
  assert.deepEqual(machine,expected)
  assert.deepEqual(record.original,cost.summary.fds)
  const fields=engine==='blood'?['version','sdk','id']:['version','sdk','id','executable','host','runtime']
  for(const name of ['A','B'])for(const field of fields)
    assert.deepEqual(record.builds[name][field],input.builds[name][field])
  assert.equal(record.pairs.length,cycles*widths.length)
  let requests=0
  for(const [i,pair] of record.pairs.entries()){
    assert.equal(pair.order,i%2?'BA':'AB')
    for(const name of pair.order){
      const row=pair[name]
      verify(row,widths[i%widths.length],name)
      requests+=row.proxy.requests
    }
  }
  assert.deepEqual(record.summary,paired(record.pairs))
  return requests
}

function review(record){
  const requests=inspect(record)
  const mutations=[
    r=>r.qualifies=true,r=>r.receipt='stale',r=>r.source='stale',r=>r.previous='stale',
    r=>r.builds.B.id='old',r=>r.builds.A.sdk='old',r=>r.pairs.pop(),r=>r.pairs[0].order='BA',
    r=>r.pairs[0].B.signed.identities=0,r=>r.pairs[0].A.proxy.failed++,
    r=>r.pairs[0].B.live.connections.free++,r=>r.pairs[0].B.reused.pids[0]++,
    r=>r.pairs[0].A.idle.fds++,r=>r.pairs[0].B.afterMs=0,r=>r.summary.idle.deltaPct++
  ]
  for(const mutate of mutations){
    const modified=structuredClone(record)
    mutate(modified)
    assert.throws(()=>inspect(modified),assert.AssertionError,String(mutate))
  }
  console.log('Rejected',mutations.length,'altered connection reports')
  console.log('Checked',engine,record.pairs.length,'pairs,',requests,'HTTP/2 reads and',
    record.pairs.length*2,'health probes')
  console.log('Original comparison',JSON.stringify(record.original))
  console.log('Equal connection counts',JSON.stringify(record.summary))
}

if(check){
  assert.ok(!output)
  review(json(check))
}else{
  assert.ok(output&&!existsSync(output))
  const lab=engine==='blood'?defaultProbe(from):prepare({from,variant:false,publicPage:true})
  try{
    const {machine}=meter(lab.home)
    const record={qualifies:false,engine,source:digest(comparison),receipt:digest(receipt),
      previous:digest(from),machine,builds:lab.report.builds,original:cost.summary.fds,pairs:[]}
    const tls=certificate(lab.home)
    for(let i=0;i<cycles*widths.length;i++){
      const width=widths[i%widths.length]
      const pair={order:i%2?'BA':'AB'}
      for(const name of pair.order){
        const row=pair[name]=await visit(lab,tls,width,name)
        console.log(i+1,name,width,JSON.stringify(['empty','shared','live','reused','idle'].map(key=>row[key])))
        verify(row,width,name)
      }
      record.pairs.push(pair)
    }
    record.summary=paired(record.pairs)
    review(record)
    writeFileSync(output,JSON.stringify(record,null,2)+'\n',{flag:'wx'})
  }finally{lab.cleanup()}
}
