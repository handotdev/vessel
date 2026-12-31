// Staged only in the disposable PostgreSQL exercise. Compare the very same
// operations, client, pool size and data on independent server launches.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { json, serve, text } from './support.mjs'
import { meter, now, paced, percentile, round } from './tests/production/measure.mjs'
import { proxy } from './tests/production/proxy.mjs'

function distribution(samples,field){
  const series=samples.map(x=>x[field])
  return Object.fromEntries([50,95,99,100].map(n=>[n===100?'max':'p'+n,round(percentile(series,n))]))
}

async function batch(front,server,pin,mode,total,offset){
  const rows=[]
  let last,dispatchGap=0
  async function send(index){
    const id=offset+index,owner='private-member-'+id
    const options={headers:{cookie:'trial=t'+(1000+id),accept:'application/vnd.vessel+json'},
      form:{operation:'first',revision:'0',expectedOwner:owner}}
    const start=now()
    if(last)dispatchGap=Math.max(dispatchGap,start-last)
    last=start
    const reply=await front.send('/picks',options)
    const roundTrip=now()-start
    assert.equal(reply.instance,server.instance)
    assert.equal(reply.status,200)
    assert.equal(reply.headers['x-bless-engine'],'blood')
    assert.match(reply.headers['cache-control'],/no-store/)
    assert.equal(reply.headers['set-cookie'],undefined)
    assert.doesNotMatch(reply.body,/node_modules|INSERT INTO|trial=t\d|postgres:|SELECT owner/)
    for(const [seen] of reply.body.matchAll(/private-member-\d+/g))assert.equal(seen,owner)
    const body=JSON.parse(reply.body)
    assert.equal(body.build,pin.build)
    assert.deepEqual(body.data,{owner,revision:1})
    assert.equal(body.actionData?.error,undefined)
    const header=reply.headers['server-timing']
    const handler=Number(header?.match(/(?:^|,\s*)handler;dur=([\d.]+)/)?.[1])
    assert.ok(Number.isFinite(handler)&&handler>=0,'Missing server duration')
    rows.push({index,roundTrip,handler,outside:roundTrip-handler})
    return {mode,status:200}
  }
  // This timer belongs to the load driver, independent of available slots.
  // It can observe a pause even when all 64 slots are in use.
  let prev=now(),timerGap=0
  const timer=setInterval(()=>{
    const at=now()
    timerGap=Math.max(timerGap,at-prev)
    prev=at
  },10)
  let timing
  try{timing=await paced({rate:400,total,limit:64,send})}
  finally{clearInterval(timer)}
  assert.equal(front.inflight,0)
  assert.equal(rows.length,total)
  assert.deepEqual(timing.statuses,{200:total})
  rows.sort((a,b)=>b.roundTrip-a.roundTrip)
  const summarize=group=>Object.fromEntries(['roundTrip','handler','outside'].map(k=>[k,distribution(group,k)]))
  return {timing,profile:summarize(rows),slowestPercent:summarize(rows.slice(0,Math.ceil(total/100))),
    dispatchGapMs:round(dispatchGap),timerGapMs:round(timerGap),
    slowest:rows.slice(0,5).map(({index,roundTrip,handler,outside})=>({index,roundTrip:round(roundTrip),handler,outside:round(outside)}))}
}

async function checkJournal(query,expected){
  const records=await query(`SELECT m.owner,m.token,m.revision,m.active,
    array_agg(j.operation) AS operations, array_agg(j.revision) AS revisions,
    bool_and(j.channel='shop' AND j.recorded IS NOT NULL) AS migrated
    FROM members m LEFT JOIN journal j USING(owner) GROUP BY m.owner`)
  assert.equal(records.length,expected)
  const remaining=new Set(Array.from({length:expected},(_,i)=>i))
  for(const r of records){
    const i=Number(r.token.slice(1))-1000
    assert.ok(remaining.delete(i))
    assert.deepEqual(r,{owner:'private-member-'+i,token:'t'+(1000+i),revision:1,active:true,
      operations:['first'],revisions:[1],migrated:true})
  }
  assert.equal(remaining.size,0)
}

export async function compareDatabase(query,mode){
  assert.ok(['load','pilot'].includes(mode))
  const full=mode==='load',sessions=full?10000:400,warm=full?1600:400,rounds=full?16:2
  const pins=json('pins.json'),perf=meter(process.cwd(),pins.revision),pairs=[]
  const tls={key:readFileSync('tls/key'),cert:readFileSync('tls/cert')}
  assert.notEqual(pins.previous.sdk,pins.candidate.sdk)
  await query("ALTER TABLE journal ADD COLUMN channel text NOT NULL DEFAULT 'shop'")
  await query('INSERT INTO migrations VALUES (3)')
  async function run(key,number){
    const [dir,pin]=key==='A'?[join(process.cwd(),'previous'),pins.previous]:[process.cwd(),pins.candidate]
    const bin=join(dir,'node_modules/vessel-react/bin/vessel.mjs'),instance='shop-'+key+'-'+number
    assert.equal(json(join(dir,'node_modules/vessel-react/package.json')).version,pin.version)
    assert.equal(json(join(dir,'.vessel/build/manifest.json')).id,pin.build)
    // This database was created by check.mjs for this command alone.
    await query('TRUNCATE journal,members')
    await query(`INSERT INTO members(owner,token)
      SELECT 'private-member-'||i,'t'||(1000+i) FROM generate_series(0,$1::int-1) AS i`,[warm+sessions])
    const front=await proxy(tls)
    let server
    try{
      const live=await serve(dir,{bin,engine:'blood',env:{...process.env,VESSEL_ORIGIN:front.origin,
        TRIAL_COUNT_ACTIONS:'true',REPLICA:instance}})
      server={...live,instance,engine:'blood'}
      front.route(server)
      const warmup=await batch(front,server,pin,'warm',warm,0)
      const before=perf.sample(server)
      const save=await batch(front,server,pin,'save',sessions,warm)
      const between=perf.sample(server)
      const duplicate=await batch(front,server,pin,'duplicate',sessions,warm)
      const after=perf.sample(server)
      front.route()
      const submitted=warm+sessions*2
      const {stats}=front
      for(const k of ['requests','completed','forwarded','posts','forwardedPosts'])assert.equal(stats[k],submitted)
      assert.deepEqual([stats.incomplete,stats.failed,stats.wrongEngine],[0,0,0])
      assert.deepEqual(stats.routed,{[instance]:submitted})
      assert.deepEqual(stats.engines,stats.routed)
      assert.deepEqual(stats.statuses,{200:submitted})
      await checkJournal(query,warm+sessions)
      await wait(12000)
      const idle=perf.sample(server)
      assert.deepEqual(front.connections(),{used:0,free:0})
      for(const sample of [between,after,idle])assert.deepEqual(sample.pids,before.pids)
      assert.ok(idle.fds<=before.fds+3)
      const pools=()=>query('SELECT pid FROM pg_stat_activity WHERE application_name=$1',[instance])
      assert.deepEqual(await pools(),[])
      const start=now()
      await server.stop()
      const shutdownMs=round(now()-start)
      assert.doesNotMatch(server.logs(),/private-member-|trial=t\d+|INSERT INTO|UPDATE members|callbacks exceeded|callback failed|handles open/)
      assert.deepEqual(await pools(),[])
      assert.equal(text(join(dir,instance+'.closed')),'closed')
      const actions=Number(text(join(dir,instance+'.actions')))
      assert.equal(actions,submitted)
      const metrics={readyMs:round(server.readyMs),shutdownMs,idleFds:idle.fds,idleRssMiB:idle.rssMiB,
        cpuUsPerRequest:round(1000*(after.cpuMs-before.cpuMs)/(sessions*2))}
      for(const [kind,{timing,profile}] of Object.entries({save,duplicate})){
        for(const field of ['p50','p95','p99']){
          for(const [k,v] of Object.entries({scheduled:timing.scheduled,service:timing.service,...profile}))
            metrics[kind+'/'+k+'/'+field]=v[field]
        }
        metrics[kind+'/driver/p99']=timing.delay.p99
      }
      for(const value of Object.values(metrics))assert.ok(Number.isFinite(value)&&value>0)
      console.error('PostgreSQL',number,key,'save and duplicate p99 ms',save.timing.scheduled.p99,
        duplicate.timing.scheduled.p99,'max driver timer gaps ms',save.timerGapMs,duplicate.timerGapMs,
        JSON.stringify({submitted,actions,effects:warm+sessions,metrics}))
      return {key,instance,pin,metrics,readyMs:server.readyMs,shutdownMs,warmup,before,save,between,duplicate,after,idle,stats,submitted,actions,
        effects:warm+sessions,openConnections:0}
    }finally{
      try{await front.close()}finally{await server?.stop()}
    }
  }
  for(let i=0;i<rounds;i++){
    const pair={order:i%2?'BA':'AB'}
    for(const key of pair.order)pair[key]=await run(key,i+1)
    pairs.push(pair)
  }
  return {mode,pins,sessions,warm,rate:400,limit:64,machine:perf.machine,pairs}
}
