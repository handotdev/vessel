// Hold the real WAL writer for part of a burst. A successful HTTP reply
// alone can hide several failed attempts to acquire the same lock.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { eventually } from '../support.mjs'
import { liveOnlyBaseline } from './baseline.mjs'
import { timings, verifyBatches, verifyWorker } from './audit.mjs'
import { prepare, replica, storage } from './lab.mjs'
import { now, paced, round, workerStats } from './measure.mjs'
import { certificate, proxy } from './proxy.mjs'
import { workload } from './workload.mjs'

const pairs=[['standalone','standalone'],['blood','blood'],['standalone','blood'],['blood','standalone']]

async function exercise(lab,tls,engines,{coldOnly=false}={}){
  const store=storage(lab.home,160),servers=[],monitor={}
  const front=await proxy(tls,lab.assets,{monitor})
  try{
    for(const [i,key] of ['A','B'].entries())
      servers.push(await replica(lab.builds[key],engines[i],store,front.origin,{metrics:'workers'}))
    front.route(...servers)
    // A deployment can race an old writer on a rollback-journal database.
    // Force the cold WAL transition on both replicas, before any schema exists.
    const opener=new DatabaseSync(store.shop)
    let tasks,cold
    try{
      const before=opener.prepare('PRAGMA journal_mode=DELETE').get().journal_mode
      opener.exec('BEGIN IMMEDIATE')
      const [traffic,barrier]=await Promise.allSettled([
        workload(lab,front,store,160,320,64),
        eventually(()=>front.stats.forwarded>=2,900).then(async()=>{
          const start=now()
          await wait(180)
          const pending=servers.filter(s=>front.pending(s)>0).map(s=>s.instance)
          const completed=front.stats.completed
          return {before,heldMs:round(now()-start),pending,completed}
        }).finally(()=>opener.exec('ROLLBACK'))
      ])
      if(barrier.status==='rejected')throw barrier.reason
      if(traffic.status==='rejected'){
        console.error('Cold opening failed',barrier.value,front.stats.statuses)
        throw traffic.reason
      }
      tasks=traffic.value
      cold=barrier.value
    }finally{opener.close()}
    const batch=total=>paced({rate:320,total,limit:64,send:tasks.next,reconcile:tasks.verify,inspect:tasks.inspect})
    const warm=await batch(160)
    const bursts=[]
    const shelf=new DatabaseSync(store.shop)
    try{
      // The original connection may still report its old journaling mode.
      cold.after=shelf.prepare('PRAGMA journal_mode').get().journal_mode
      const holds=coldOnly?[]:[['/account',store.db],['/',shelf]]
      for(const [path,db] of holds){
        const pending=[]
        monitor.post=(upstream,url,request,response)=>{
          if(url===path)request.once('finish',()=>pending.push({instance:upstream.instance,response}))
        }
        db.exec('BEGIN IMMEDIATE')
        const start=now()
        const release=wait(420).then(()=>{
          const sent=pending.filter(item=>item.response()===undefined).map(item=>item.instance)
          db.exec('ROLLBACK')
          return {heldMs:round(now()-start),sent}
        })
        const traffic=batch(320)
        const results=await Promise.allSettled([traffic,release])
        for(const part of results)if(part.status==='rejected')throw part.reason
        const [timing,hold]=results.map(part=>part.value)
        bursts.push({path,...hold,timing})
        delete monitor.post
      }
    }finally{shelf.close()}
    const checks=tasks.verify()
    const stopped=[]
    for(const server of servers){
      const start=now()
      await server.close()
      stopped.push({instance:server.instance,startupMs:round(server.startupMs),readyMs:round(server.readyMs),
        shutdownMs:round(now()-start),metrics:workerStats(server)})
    }
    return {engines,cold,warm,bursts,checks,stopped,readinessRequests:servers.length}
  }finally{
    await front.close()
    try{await Promise.all(servers.map(server=>server.close()))}finally{store.close()}
  }
}

function verifyOpening({engines,cold,warm,bursts,checks,stopped,readinessRequests}){
  const instances=['A-'+engines[0],'B-'+engines[1]]
  assert.equal(readinessRequests,2)
  assert.deepEqual([cold.before,cold.after,cold.completed],['delete','wal',0])
  assert.deepEqual(cold.pending,instances)
  assert.ok(cold.heldMs>=170&&cold.heldMs<1000)
  const config={rate:320,limit:64,users:160,mix:'shop',engine:engines[0],peer:engines[1],cycles:0}
  timings(warm,config,.5)
  verifyBatches(checks,config,[warm,...bursts.map(b=>b.timing)])
  assert.deepEqual(stopped.map(s=>s.instance),instances)
  for(const [i,server] of stopped.entries()){
    verifyWorker(server,engines[i])
    if(engines[i]==='blood')assert.equal(server.metrics,null)
  }
  return {instances,config}
}

export function verifyPressure(results,previousBuild){
  assert.ok(Array.isArray(results),'Missing writer pressure results')
  assert.deepEqual(results.map(r=>r.engines),pairs,'Unexpected writer pressure pairs')
  let slowestP99=0,queuePeak=0
  for(const row of results){
    const {warm,bursts,checks:c}=row
    const {instances,config}=verifyOpening(row)
    assert.deepEqual(bursts.map(r=>r.path),['/account','/'])
    let previous=warm
    for(const {heldMs,sent,timing:m} of bursts){
      assert.ok(heldMs>=410&&heldMs<1000)
      assert.deepEqual([...new Set(sent)].sort(),instances,'Both replicas must owe the held writer a native form')
      assert.ok(sent.length<=20)
      timings(m,config,1)
      assert.ok(Date.parse(m.start)>=Date.parse(previous.start)+previous.wallMs)
      previous=m
      assert.ok(m.elapsedMs<2500)
      slowestP99=Math.max(slowestP99,m.scheduled.p99)
      queuePeak=Math.max(queuePeak,m.queuePeak)
      assert.deepEqual(m.statuses,{200:260,303:40,422:20})
    }
    for(const [i,server] of row.stopped.entries()){
      if(row.engines[i]!=='standalone')continue
      const count=server.metrics.dbWriteDeferrals
      if(i===0&&liveOnlyBaseline(previousBuild)){
        assert.equal(count,undefined)
        continue
      }
      // Two deliberate holds, one active waiter per WAL per worker.
      // Even a zero-duration SQLite call must yield between attempts.
      assert.ok(Number.isSafeInteger(count)&&count>0&&count<=100,
        'Missing or excessive SQLite write deferrals on '+server.instance)
    }
    const p=c.proxy
    assert.deepEqual([c.setup,c.verified,p.requests,p.completed],[160,800,960,960])
    assert.deepEqual([p.posts,p.forwardedPosts,c.submitted,c.executions],[200,200,200,200])
    assert.deepEqual([c.journal,c.shopEffects,c.statuses[422]],[100,50,50])
    assert.deepEqual(p.routed,{[instances[0]]:455,[instances[1]]:455})
  }
  return {cases:results.length,probes:8,requests:3840,posts:800,committed:600,invalid:200,slowestP99,queuePeak}
}

export async function pressure(lab,tls){
  const results=[]
  for(const engines of pairs){
    const row=await exercise(lab,tls,engines)
    results.push(row)
    const {stopped,bursts,checks}=row
    console.log('Writer pressure',JSON.stringify({engines,cold:row.cold,requests:checks.proxy.completed,posts:checks.submitted,
      journal:checks.journal,shelf:checks.shopEffects,invalid:checks.statuses[422],
      holds:bursts.map(r=>[r.heldMs,r.sent.length,r.timing.scheduled.p99,r.timing.queuePeak]),
      dbBusy:stopped.map(r=>r.metrics?.dbBusy??null),
      dbWriteDeferrals:stopped.map(r=>r.metrics?.dbWriteDeferrals??null)}))
  }
  verifyPressure(results,lab.report.builds.A)
  return results
}

// Repeat the failing upgrade direction on a fresh database each time.
// Follow the first visits with real forms to prove that both writers work.
async function coldStarts(lab,tls,rounds){
  let requests=0,posts=0,committed=0,probes=0
  for(let i=1;i<=rounds;i++){
    const row=await exercise(lab,tls,['blood','standalone'],{coldOnly:true})
    const {instances}=verifyOpening(row)
    const {checks:c,cold,readinessRequests}=row
    assert.deepEqual(c.proxy.routed,{[instances[0]]:155,[instances[1]]:155})
    assert.deepEqual([c.submitted,c.journal,c.shopEffects,c.statuses[422]],[40,20,10,10])
    requests+=c.proxy.completed
    posts+=c.submitted
    committed+=c.journal+c.shopEffects
    probes+=readinessRequests
    console.log('Cold start',JSON.stringify({round:i,cold,requests,posts,committed,probes}))
  }
}

if(import.meta.main){
  const {values}=parseArgs({options:{from:{type:'string'},'cold-rounds':{type:'string'}}})
  const rounds=Number(values['cold-rounds']??0)
  if('cold-rounds' in values)assert.ok(Number.isSafeInteger(rounds)&&rounds>0,'Use a positive number of cold starts')
  const lab=prepare({from:values.from})
  try{
    const tls=certificate(lab.home)
    if(rounds)await coldStarts(lab,tls,rounds)
    else await pressure(lab,tls)
  }finally{lab.cleanup()}
}
