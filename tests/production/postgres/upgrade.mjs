// Staged beside check.mjs inside the private PostgreSQL network. These are
// the actual packed CLIs and the application's normal pg pools and callbacks.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { eventually, json, serve, text } from './support.mjs'
import { meter, now, paced, round } from './tests/production/measure.mjs'
import { proxy } from './tests/production/proxy.mjs'

const account=i=>'private-member-'+i
const nav='application/vnd.vessel+json'
const operations=['first','second','third']
const passes=[
  // One request per identity in each pass. Finish a pass before the same
  // identity can submit another operation. The store never supplies expectations.
  {mode:'initial',to:'A',revision:0},
  {mode:'save',to:'A',revision:1,operation:'first',base:0,native:true,status:303,change:'migrate'},
  {mode:'afterUpgrade',to:'B',revision:1,change:'dropA'},
  {mode:'duplicate',to:'B',revision:1,operation:'first',base:0},
  {mode:'stale',to:'AB',revision:1,operation:'stale',base:0,status:422,reconnect:'A'},
  {mode:'switched',to:'BA',revision:1,operation:'wrong',base:1,status:409},
  {mode:'saveAgain',to:'B',revision:2,operation:'second',base:1},
  {mode:'rollback',to:'A',revision:2,html:true,change:'dropB'},
  {mode:'lastSave',to:'BA',revision:3,operation:'third',base:2,reconnect:'B'},
  {mode:'final',to:'A',revision:3,expire:true}
]

export async function exercise(query,mode,retention=false){
  assert.ok(['load','pilot'].includes(mode))
  const sessions=mode==='load'?10000:400,rate=400,limit=64,pins=json('pins.json')
  const front=await proxy({key:readFileSync('tls/key'),cert:readFileSync('tls/cert')})
  const perf=meter(process.cwd(),pins.revision)
  const servers={},processes={},windows=[],dropped={}
  let submitted=0,offset=0,changes
  const pools=name=>query('SELECT pid,state FROM pg_stat_activity WHERE application_name=$1',[name])
  async function open(key,dir,pin){
    const bin=join(dir,'node_modules/vessel-react/bin/vessel.mjs')
    assert.equal(json(join(dir,'node_modules/vessel-react/package.json')).version,pin.version)
    assert.equal(json(join(dir,'.vessel/build/manifest.json')).id,pin.build)
    const instance='shop-'+key
    const s=await serve(dir,{bin,engine:'blood',env:{...process.env,VESSEL_ORIGIN:front.origin,
      TRIAL_COUNT_ACTIONS:'true',REPLICA:instance}})
    servers[key]={...s,instance,dir,engine:'blood',pin}
    processes[key]={readyMs:round(s.readyMs),submissions:0}
  }
  async function close(key){
    const server=servers[key],info=processes[key]
    const {instance,dir}=server
    const at=now()
    await server.stop()
    info.shutdownMs=round(now()-at)
    assert.doesNotMatch(server.logs(),/private-member-|trial=t\d+|INSERT INTO|UPDATE members|callbacks exceeded|callback failed|handles open/)
    assert.equal(text(join(dir,instance+'.closed')),'closed')
    info.actions=Number(text(join(dir,instance+'.actions')))
    assert.equal(info.actions,info.submissions)
    assert.deepEqual(await pools(instance),[])
    if(retention){
      info.memory=json(join(dir,instance+'.memory'))
      for(const window of windows){
        for(const reading of [window.idle,window.settled].filter(Boolean)){
          const last=info.memory.findLast(s=>s.at<=reading.at)
          assert.ok(last&&reading.at-last.at<4000,'Missing idle heap sample')
          assert.equal(last.queued,0)
          assert.equal(last.submissions,window.submissions[key])
          reading[key].renderer=last
        }
      }
    }
  }
  async function change(kind){
    if(kind==='migrate'){
      await query('BEGIN')
      try{
        await query("SET LOCAL lock_timeout = '2s'")
        await query("ALTER TABLE journal ADD COLUMN channel text NOT NULL DEFAULT 'shop'")
        await query('INSERT INTO migrations VALUES (3)')
        await query('COMMIT')
      }catch(error){await query('ROLLBACK');throw error}
      return {version:3}
    }
    // Only terminate idle connections from the off-traffic version. The
    // separate locked transaction in check.mjs tests an in-flight disconnect.
    const key=kind.at(-1),server=servers[key]
    assert.equal(front.pending(server),0)
    const clients=await pools(server.instance)
    assert.ok(clients.length>=1&&clients.length<=3)
    dropped[key]=clients.map(c=>c.pid)
    for(const {pid,state} of clients){
      assert.equal(state,'idle')
      const [r]=await query('SELECT pg_terminate_backend($1) AS stopped',[pid])
      assert.ok(r.stopped)
    }
    await eventually(async()=>!(await pools(server.instance)).length&&server.logs().includes('Trial pool released'))
    return {dropped:clients.length}
  }
  async function run(pass,total){
    const {to,mode,operation,base,revision,native,expire,html}=pass
    const selected=[...to].map(k=>servers[k])
    front.route(...selected)
    const counts={},statuses={}
    let completed=0,background,issue
    const send=async i=>{
      const owner=account(offset+i)
      const status=expire&&i%10===0?401:pass.status??200
      const form=operation?{operation,revision:String(base),expectedOwner:status===409?account(offset+(i+1)%sessions):owner}:undefined
      if(form)submitted++
      const headers={cookie:'trial=t'+(1000+offset+i),accept:html||native?'text/html':nav}
      const reply=await front.send('/picks',{headers,form})
      const server=selected.find(s=>s.instance===reply.instance)
      assert.ok(server,'Unexpected upstream in '+mode)
      const key=server.instance.at(-1)
      counts[key]=(counts[key]??0)+1
      if(form)processes[key].submissions++
      assert.equal(reply.status,status,mode+' returned '+reply.status+' on '+key)
      assert.equal(reply.headers['x-bless-engine'],'blood')
      assert.match(reply.headers['cache-control'],/no-store/)
      assert.equal(reply.headers['set-cookie'],undefined)
      assert.doesNotMatch(reply.body,/node_modules|INSERT INTO|trial=t\d|postgres:|SELECT owner/)
      if(native){
        assert.equal(reply.headers.location,'/picks')
        assert.equal(reply.body,'')
      }else if(status===409||status===401){
        assert.doesNotMatch(reply.body,/private-member-/)
        assert.equal(JSON.parse(reply.body).error.status,status)
      }else{
        for(const [seen] of reply.body.matchAll(/private-member-\d+/g))assert.equal(seen,owner)
        if(html){
          assert.ok(reply.body.includes('<h1>'+owner+'</h1><output>'+revision+'</output>'))
        }else{
          const body=JSON.parse(reply.body)
          assert.equal(body.build,server.pin.build)
          assert.deepEqual(body.data,{owner,revision})
          assert.equal(body.actionData?.error,status===422?'Refresh the record':undefined)
        }
      }
      statuses[status]=(statuses[status]??0)+1
      completed++
      return {mode,status}
    }
    function tick(due){
      if(issue)throw issue
      if(!pass.change||background||due<total/4)return
      const at=now(),before=completed
      background=change(pass.change).then(result=>{
        changes.push({name:pass.change,before,after:completed,ms:round(now()-at),...result})
        assert.ok(before>0&&completed<total,'Change did not occur during '+mode)
      }).catch(error=>{issue=error})
    }
    let timing
    try{timing=await paced({rate,total,limit,send,tick})}
    finally{await background}
    if(issue)throw issue
    if(pass.change)assert.ok(background)
    assert.deepEqual(statuses,expire?{200:total*.9,401:total*.1}:{[pass.status??200]:total})
    assert.deepEqual(timing.statuses,statuses)
    for(const k of to)assert.equal(counts[k],total/to.length)
    assert.equal(front.inflight,0)
    if(pass.reconnect){
      const key=pass.reconnect
      const clients=await pools(servers[key].instance)
      assert.ok(clients.length>=1&&clients.length<=3)
      for(const {pid} of clients)assert.ok(!dropped[key].includes(pid))
      changes.find(e=>e.name==='drop'+key).reconnected=clients.length
    }
    return {mode,counts,timing}
  }
  async function window(number,reverse){
    const rows=[]
    changes=[]
    offset=(number-1)*sessions
    const identities=number*sessions
    await query(`INSERT INTO members(owner,token)
      SELECT 'private-member-'||i,'t'||(1000+i) FROM generate_series($1::int,$2::int-1) AS i`,[offset,identities])
    const swap=value=>reverse?value?.replace(/[AB]/g,k=>k==='A'?'B':'A'):value
    const warmup=await run({to:'AB',mode:'warm',revision:0},rate)
    const sample=()=>Object.fromEntries(Object.entries(servers).map(([k,s])=>[k,perf.sample(s)]))
    const warm=sample()
    for(const step of passes){
      const pass={...step,to:swap(step.to),reconnect:swap(step.reconnect),
        change:step.change==='migrate'&&number>1?undefined:swap(step.change)}
      if(pass.expire){
        const expired=await query(`UPDATE members SET active=false
          WHERE owner LIKE 'private-member-%' AND active AND right(owner,1)='0' RETURNING owner`)
        assert.equal(expired.length,sessions/10)
      }
      const row=await run(pass,sessions)
      rows.push({...row,sample:sample()})
      console.error('PostgreSQL',row.mode,row.timing.total,'p50/p95/p99 ms',
        row.timing.scheduled.p50,row.timing.scheduled.p95,row.timing.scheduled.p99)
    }
    const {stats}=front
    front.route()
    const requests=passes.length*identities+rate*number
    assert.equal(submitted,identities*6)
    assert.deepEqual([stats.requests,stats.completed,stats.forwarded],[requests,requests,requests])
    assert.deepEqual([stats.posts,stats.forwardedPosts],[submitted,submitted])
    assert.deepEqual([stats.incomplete,stats.failed,stats.wrongEngine],[0,0,0])
    assert.deepEqual(stats.engines,stats.routed)
    assert.deepEqual(stats.statuses,{200:6*identities+9*identities/10+rate*number,
      303:identities,401:identities/10,409:identities,422:identities})
    assert.deepEqual(changes.map(e=>e.name),[...number===1?['migrate']:[],swap('dropA'),swap('dropB')])
    const members=await query(`SELECT m.owner,m.revision,m.active,array_agg(j.operation ORDER BY j.revision) AS operations,
      array_agg(j.revision ORDER BY j.revision) AS revisions, bool_and(j.channel='shop' AND j.recorded IS NOT NULL) AS migrated
      FROM members m LEFT JOIN journal j USING(owner) WHERE m.owner LIKE 'private-member-%' GROUP BY m.owner`)
    assert.equal(members.length,identities)
    const expected=new Set(Array.from({length:identities},(_,i)=>account(i)))
    for(const row of members){
      assert.ok(expected.delete(row.owner))
      assert.equal(row.active,!row.owner.endsWith('0'))
      assert.equal(row.revision,3)
      assert.equal(row.migrated,true)
      assert.deepEqual(row.operations,operations)
      assert.deepEqual(row.revisions,[1,2,3])
    }
    assert.equal(expected.size,0)
    assert.deepEqual(await query('SELECT version FROM migrations ORDER BY version'),[{version:1},{version:2},{version:3}])
    // A renderer can keep a warm heap longer than its pool's idle
    // connections. Observe a second window without forcing collection.
    const startIdle=now()
    async function afterIdle(seconds){
      await wait(Math.max(0,seconds*1000-(now()-startIdle)))
      const snapshot=sample()
      assert.deepEqual(front.connections(),{used:0,free:0})
      for(const key of ['A','B']){
        assert.deepEqual(snapshot[key].pids,warm[key].pids)
        assert.ok(snapshot[key].fds<=warm[key].fds+3)
        assert.deepEqual(await pools(servers[key].instance),[])
      }
      return {...snapshot,at:Date.now(),afterMs:round(now()-startIdle),poolConnections:0}
    }
    const idle=await afterIdle(12)
    const settled=mode==='load'?await afterIdle(60):undefined
    const submissions={A:processes.A.submissions,B:processes.B.submissions}
    const last=settled??idle
    console.error('Verified window',number,'accounts so far',identities,'idle MiB',last.A.rssMiB,last.B.rssMiB)
    return {number,first:swap('A'),warmup,warm,rows,changes,submissions,idle,settled}
  }
  try{
    await open('A',join(process.cwd(),'previous'),pins.previous)
    await open('B',process.cwd(),pins.candidate)
    // Keep the same process pair for all four cohorts. Each server gets
    // each traffic role twice, including the phase just before idle.
    for(const reverse of retention?[false,true,true,false]:[false]){
      const run=await window(windows.length+1,reverse)
      if(windows.length)for(const key of ['A','B'])
        assert.deepEqual(run.warm[key].pids,windows[0].warm[key].pids)
      windows.push(run)
    }
    for(const key of ['A','B'])await close(key)
    const actions=processes.A.actions+processes.B.actions
    assert.equal(actions,submitted)
    const identities=sessions*windows.length
    return {mode,pins,sessions,identities,rate,limit,machine:perf.machine,...retention?{windows}:windows[0],
      stats:front.stats,submitted,actions,effects:identities*3,migrations:3,expired:identities/10,processes,openConnections:0}
  }finally{
    await front.close()
    await Promise.all(Object.values(servers).map(server=>server.stop()))
  }
}
