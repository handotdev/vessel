// Fill the actual reservation pool over HTTP/2. Only --pilot shortens the
// 30 minute TTL, after checking the real limit and the existing shelves.
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { checkElapsed, stamp } from './clock.mjs'
import { nav, prepare, replica, storage } from './lab.mjs'
import { meter, paced } from './measure.mjs'
import { proxy, certificate } from './proxy.mjs'
import { reservation, sessionKey } from './shelves.mjs'
import { cpu, stop } from './soak.mjs'
import { verifyShopData } from './views.mjs'

const {values:{pilot=false,output}}=parseArgs({options:{pilot:{type:'boolean'},output:{type:'string'}}})
assert.ok(output&&!existsSync(output),'Supply a new --output file')
const capacity=16_384
const lab=prepare()
try{
  const {machine,sample}=meter(lab.home)
  const store=storage(lab.home)
  const front=await proxy(certificate(lab.home),lab.assets)
  const servers=[],keys=new Map(),active=new Map(),pending=new Map(),issued=[],original=new Map()
  const milestones={},phases={},statuses={},destinations={},visits={}
  let db,posts=0,verified=0
  const snapshot=()=>servers.map(sample)
  try{
    for(const [name,engine] of [['A','blood'],['B','standalone']]){
      servers.push(await replica(lab.builds[name],engine,store,front.origin,{metrics:'workers'}))
    }
    front.route(...servers)
    const initial=snapshot(),beginTrial=stamp()
    async function visit(kind,i,expected,slug){
      const write=Boolean(slug),empty=kind==='new'
      const cookie=issued[i]
      const headers={accept:write?'text/html':nav}
      if(cookie)headers.cookie=cookie
      assert.equal(Boolean(cookie),!empty)
      if(write)posts++
      const form=write?{intent:kind==='remove'?'remove':'save',slug}:undefined
      const start=Math.floor(Date.now()/1000)
      const {status,body,instance,headers:h}=await front.send(write?'/':'/saved',{headers,form})
      assert.equal(status,expected,kind+' visitor '+i+' returned '+status)
      const server=servers.find(s=>s.instance===instance)
      assert.equal(h['x-bless-engine'],server.engine)
      assert.match(h['cache-control'],/no-store/)
      assert.doesNotMatch(body,/runout=|[0-9a-f]{48}|private-member-|INSERT INTO picks|pending_shelves|first_saves/)
      if(empty&&status===200){
        const key=reservation(h)
        assert.ok(!keys.has(sessionKey(key)),'Reissued a cookie')
        keys.set(sessionKey(key),key)
        issued[i]=key
        pending.set(key,{earliest:start+1800,latest:Math.floor(Date.now()/1000)+1800})
      }else assert.equal(h['set-cookie'],undefined)
      if(status===503)assert.equal(h['retry-after'],'60')
      if(status===303){
        assert.equal(h.location,'/')
        if(kind==='promote'){
          assert.ok(pending.delete(cookie))
          assert.ok(!active.has(cookie))
          original.set(cookie,slug)
          active.set(cookie,slug)
        }else{
          assert.equal(original.get(cookie),slug)
          assert.equal(active.get(cookie),kind==='remove'?slug:null)
          active.set(cookie,kind==='remove'?null:slug)
        }
      }
      if(status===200){
        const view=JSON.parse(body)
        assert.equal(view.build,server.build.id)
        if(!empty)assert.ok(active.has(cookie))
        verifyShopData('saved',view.data,empty||!active.get(cookie)?[]:[active.get(cookie)])
      }
      statuses[status]=(statuses[status]??0)+1
      destinations[instance]=(destinations[instance]??0)+1
      const key=instance+'/'+kind+'/'+status
      visits[key]=(visits[key]??0)+1
      verified++
      return {status,instance,mode:kind}
    }

    function inspect(name){
      const rows=db.prepare('SELECT id,expires FROM pending_shelves').all()
      assert.equal(rows.length,pending.size)
      assert.ok(rows.length<=capacity)
      for(const {id,expires} of rows){
        const term=pending.get(keys.get(id))
        assert.ok(term&&term.earliest<=expires&&expires<=term.latest,'Unexpected shelf or expiry')
      }
      for(const [key,table] of [['id','sessions'],['session','picks'],['session','first_saves']]){
        const seen=new Set()
        for(const row of db.prepare('SELECT * FROM '+table).iterate()){
          const keyValue=keys.get(row[key])
          assert.ok(active.has(keyValue)&&!seen.has(keyValue),'Unknown or duplicated active shelf')
          if(key==='session')assert.equal(row.slug,(table==='picks'?active:original).get(keyValue))
          seen.add(keyValue)
        }
        assert.equal(seen.size,table==='picks'?[...active.values()].filter(Boolean).length:active.size)
      }
      assert.equal(front.inflight,0)
      assert.equal(store.db.prepare('SELECT count(*) AS n FROM executions').get().n,posts)
      const resources=snapshot()
      for(const [i,sample] of resources.entries())assert.deepEqual(sample.pids,initial[i].pids)
      milestones[name]={at:new Date().toISOString(),pending:rows.length,activated:active.size,
        picks:[...active.values()].filter(Boolean).length,verified,posts,resources}
      console.log(name,rows.length,'reservations',active.size,'active shelves',milestones[name].picks,'picks',verified,'verified')
    }

    // Both engines admit, save and read. No identity is recovered from SQL.
    for(let i=0;i<4;i++){
      await visit('new',i,200)
      await visit('promote',i,303,i%2?'blue-hour':'after-rain')
      await visit('existing',i,200)
    }
    db=new DatabaseSync(store.shop,{readOnly:!pilot})
    inspect('initial')
    const first=issued.length
    const existing=n=>visit('existing',n%4,200)
    const fillRate=pilot?352:11
    const fillTotal=capacity+Math.floor(capacity/10)
    // 10 new visitors and one saved shelf in every 11 requests.
    phases.fill=await paced({rate:fillRate,total:fillTotal,send:n=>n%11===10?
      existing(Math.floor(n/11)):visit('new',first+n-Math.floor(n/11),200)})
    assert.equal(pending.size,capacity)
    inspect('full')
    phases.pressure=await paced({rate:11,total:11*(pilot?2:60),send:n=>n%11===10?
      existing(Math.floor(n/11)):visit('new',-1,503)})
    inspect('pressure')

    // An activated visitor must be able to change the shelf on either
    // replica at full admission pressure. Deleting the only pick must
    // preserve the first-save receipt. Read the result through both.
    await visit('remove',0,303,'after-rain')
    await existing(0)
    await existing(0)
    inspect('emptied')
    await visit('restore',0,303,'after-rain')
    await existing(0)
    await existing(0)
    inspect('restored')

    // A successful promotion frees one slot. The next visitor can use it.
    const last=first+capacity-1
    await visit('promote',last,303,'blue-hour')
    await visit('existing',last,200)
    await visit('new',last+1,200)
    await visit('new',-1,503)
    await visit('new',-1,503)
    inspect('reused')

    // Continue existing visits across the oldest keys' expiry, with no
    // writes to the store by the controller in the full rehearsal.
    phases.returning=await paced({rate:12,total:12*(pilot?2:115),send:existing})
    if(pilot){
      const expire=db.prepare('UPDATE pending_shelves SET expires=0 WHERE id=?')
      for(const cookie of issued.slice(first,first+128)){
        assert.equal(expire.run(sessionKey(cookie)).changes,1)
        pending.set(cookie,{earliest:0,latest:0})
      }
    }
    await visit('expired',first,409,'blue-hour')
    await visit('expired',first+1,409,'after-rain')
    inspect('expired')
    const before=issued.length
    phases.reopen=await paced({rate:9,total:9*(pilot?3:60),send:n=>n%9===8?
      existing(Math.floor(n/9)):visit('new',before+n-Math.floor(n/9),200)})
    // The exact number pruned can differ across a one-second boundary.
    // Every definitely expired key must be gone. No valid key may vanish.
    const live=new Set(db.prepare('SELECT id FROM pending_shelves').all().map(row=>keys.get(row.id)))
    const finish=Math.floor(Date.now()/1000)
    const begin=Math.floor(Date.parse(phases.reopen.start)/1000)
    const oldSize=pending.size
    for(const [cookie,{earliest,latest}] of pending){
      if(live.has(cookie))assert.ok(latest>begin,'An expired shelf survived cleanup')
      else{
        assert.ok(earliest<=finish,'Pruned a live shelf')
        pending.delete(cookie)
      }
    }
    const pruned=oldSize-pending.size
    assert.ok(pruned>=128)
    await visit('promote',before,303,'after-rain')
    await visit('existing',before,200)
    inspect('recovered')
    const finished=stamp()
    const elapsedMs=finished.at-beginTrial.at,wallMs=finished.wall-beginTrial.wall
    checkElapsed(elapsedMs,wallMs)
    if(!pilot)assert.ok(elapsedMs>=1800000)
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(),undefined)

    const {stats}=front
    for(const field of ['completed','forwarded','requests'])assert.equal(stats[field],verified)
    for(const field of ['posts','forwardedPosts'])assert.equal(stats[field],posts)
    assert.deepEqual(stats.statuses,statuses)
    assert.deepEqual(stats.routed,destinations)
    assert.deepEqual(stats.engines,destinations)
    assert.equal(stats.wrongEngine+stats.incomplete+stats.failed,0)
    for(const {instance} of servers){
      assert.equal(visits[instance+'/new/503'],pilot?11:301)
      assert.equal(visits[instance+'/expired/409'],1)
      assert.ok(visits[instance+'/promote/303']>=2&&visits[instance+'/existing/200']>0)
    }
    assert.equal(verified,12+fillTotal+11*(pilot?2:60)+6+5+12*(pilot?2:115)+2+9*(pilot?3:60)+2)
    assert.equal(keys.size,4+capacity+1+8*(pilot?3:60))
    assert.equal(posts,10)
    const count=q=>store.db.prepare(q).get().n
    assert.equal(count("SELECT count(*) AS n FROM executions WHERE operation='save'"),9)
    assert.equal(count("SELECT count(*) AS n FROM executions WHERE operation='remove'"),1)
    assert.equal(active.size,6)
    assert.deepEqual([statuses[303],statuses[409],statuses[503]],[8,2,pilot?22:602])
    assert.equal(keys.size,issued.length)
    const final=snapshot()
    const cpuMs=servers.map((_,i)=>cpu(initial[i],final[i]))
    front.route()
    const exits=await Promise.all(servers.map(stop))
    writeFileSync(output,JSON.stringify({...lab.report,machine,qualifies:false,pilot,capacity,phases,milestones,pruned,
      start:new Date(beginTrial.wall).toISOString(),elapsedMs,wallMs,initial,final,
      keys:keys.size,active:active.size,readinessRequests:2,verified,posts,stats,visits,cpuMs,exits})+'\n',{flag:'wx'})
    console.log('Complete',verified,'requests,',keys.size,'keys,',pruned,'pruned',statuses)
  }finally{
    await front.close()
    try{await Promise.all(servers.map(s=>s.close()))}finally{db?.close();store.close()}
  }
}finally{lab.cleanup()}
