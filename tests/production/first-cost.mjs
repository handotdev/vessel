// Measure the cost of recovering the first save. Only the application changes.
// The same SDK, listener and standalone host run both versions.
import assert from 'node:assert/strict'
import { existsSync, statfsSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { paired } from './compare.mjs'
import { nav, prepare, replica, storage } from './lab.mjs'
import { meter, paced, round } from './measure.mjs'
import { certificate, proxy } from './proxy.mjs'
import { reservation, sessionKey } from './shelves.mjs'
import { cpu, stop } from './soak.mjs'
import { verifyShopData, verifySnapshot } from './views.mjs'

const {values:{pilot=false,output}}=parseArgs({options:{pilot:{type:'boolean'},output:{type:'string'}}})
assert.ok(output&&!existsSync(output),'Supply a new --output file')
const config={rounds:pilot?4:16,rate:320,limit:64,warm:pilot?32:160,users:pilot?96:960}
const {rate,limit,rounds,warm,users}=config
const slug=i=>i%2?'blue-hour':'after-rain'
const count=(db,table)=>db.prepare('SELECT count(*) AS n FROM '+table).get().n

async function trial(lab,tls,sample,engine,name){
  const store=storage(lab.home)
  const front=await proxy(tls,lab.assets)
  const build=lab.builds[name],reserve=name==='B'
  const tokens=new Map(),owners=new Map(),metrics={}
  let server,shop
  try{
    server=await replica(build,engine,store,front.origin,{metrics:'workers'})
    front.route(server)
    const batch=async(mode,offset,total)=>{
      const save=mode==='save',read=mode==='read'
      const result=await paced({rate,limit,total,async send(n){
        const i=offset+n
        const cookie=tokens.get(i)
        assert.equal(Boolean(cookie),read||(save&&reserve))
        const headers={accept:read?nav:'text/html',...(cookie&&{cookie})}
        const form=save?{slug:slug(i),intent:'save'}:undefined
        const reply=await front.send(read?'/saved':'/',{headers,form})
        const {status,body,instance}=reply
        assert.equal(instance,server.instance)
        assert.equal(reply.headers['x-bless-engine'],engine)
        assert.equal(status,save?303:200)
        assert.match(reply.headers['cache-control'],/no-store/)
        assert.doesNotMatch(body,/runout=|[0-9a-f]{48}|private-member-|INSERT INTO picks|pending_shelves|first_saves/)
        const issuesCookie=reserve?mode==='open':save
        if(issuesCookie){
          const cookie=reservation(reply.headers,{legacy:!reserve})
          const key=sessionKey(cookie)
          assert.ok(!owners.has(key)&&!tokens.has(i),'A shelf must have one owner')
          tokens.set(i,cookie)
          owners.set(key,i)
        }else assert.equal(reply.headers['set-cookie'],undefined)
        if(save)assert.equal(reply.headers.location,'/')
        else if(read){
          const state=JSON.parse(body)
          assert.equal(state.build,build.id)
          verifyShopData('saved',state.data,[slug(i)])
        }else{
          assert.ok(body.includes('<h1>'+build.title+'</h1>'))
          assert.doesNotMatch(body,/data-save="[^"]+"[^>]*aria-pressed="true"/)
          verifySnapshot(body,build.id,null,[])
        }
        return {mode,status,instance}
      }}).catch(error=>{
        let freeMiB
        try{
          const {bsize,bavail}=statfsSync(lab.home)
          freeMiB=Math.floor(bsize*bavail/1048576)
        }catch{}
        console.error('Interrupted visit',JSON.stringify({engine,name,mode,offset,total,freeMiB,proxy:front.stats}))
        throw error
      })
      assert.deepEqual(result.statuses,{[save?303:200]:total})
      return result
    }
    const modes=['open','save','read']
    const warmup={},measured={}
    for(const mode of modes)warmup[mode]=await batch(mode,0,warm)
    assert.equal(tokens.size,warm)
    const before=sample(server)
    let previous=before
    for(const mode of modes){
      const result=measured[mode]=await batch(mode,warm,users)
      result.after=sample(server)
      result.cpuMs=cpu(previous,result.after)
      previous=result.after
      for(const p of ['p50','p95','p99'])metrics[mode+'/'+p]=result.scheduled[p]
      metrics[mode+'/cpuUs']=round(1000*result.cpuMs/users)
    }
    metrics.cpuUsPerVisit=round(1000*cpu(before,previous)/users)
    const total=warm+users
    assert.equal(tokens.size,total)
    assert.equal(owners.size,total)
    assert.equal(front.inflight,0)
    const stats=front.stats
    for(const key of ['posts','forwardedPosts'])assert.equal(stats[key],total)
    for(const key of ['requests','forwarded','completed'])assert.equal(stats[key],3*total)
    assert.deepEqual(stats.routed,{[server.instance]:3*total})
    assert.deepEqual(stats.engines,stats.routed)
    assert.equal(stats.wrongEngine+stats.failed+stats.incomplete,0)
    front.route()
    const exit=await stop(server)
    shop=new DatabaseSync(store.shop,{readOnly:true})
    const executions=count(store.db,'executions')
    assert.equal(executions,total)
    for(const table of reserve?['sessions','picks','first_saves']:['sessions','picks']){
      assert.equal(count(shop,table),total)
      if(table==='sessions')continue
      const seen=new Set()
      for(const row of shop.prepare('SELECT session,slug FROM '+table).iterate()){
        const index=owners.get(row.session)
        assert.ok(index!==undefined&&!seen.has(index),'A record is missing or duplicated')
        assert.equal(row.slug,slug(index))
        seen.add(index)
      }
      assert.equal(seen.size,total)
    }
    if(reserve)assert.equal(count(shop,'pending_shelves'),0)
    assert.equal(shop.prepare('PRAGMA foreign_key_check').get(),undefined)
    return {name,readinessRequests:1,before,warmup,measured,metrics,exit,stats,executions,verified:total}
  }finally{
    await front.close()
    try{await server?.close()}finally{shop?.close();store.close()}
  }
}

const lab=prepare({variant:false,compareShelves:true})
try{
  const {A,B}=lab.report.builds
  for(const k of ['sdk','host','runtime','version'])assert.deepEqual(A[k],B[k])
  assert.notEqual(A.executable,B.executable)
  const tls=certificate(lab.home)
  const {machine,sample}=meter(lab.home)
  const groups=[{engine:'blood',pairs:[]},{engine:'standalone',pairs:[]}]
  for(let i=0;i<rounds;i++){
    for(const {engine,pairs} of i%4<2?groups:[...groups].reverse()){
      const pair={order:i%2?'BA':'AB'}
      for(const name of pair.order){
        console.log('Starting visit',i+1,engine,name,new Date().toISOString())
        pair[name]=await trial(lab,tls,sample,engine,name)
      }
      pairs.push(pair)
      console.log(i+1,engine,pair.order,'CPU µs per visitor',pair.A.metrics.cpuUsPerVisit,pair.B.metrics.cpuUsPerVisit)
    }
  }
  for(const group of groups){
    group.summary=paired(group.pairs)
    console.log(group.engine,group.summary)
  }
  writeFileSync(output,JSON.stringify({...lab.report,qualifies:false,comparison:'shelves',config,machine,groups})+'\n',{flag:'wx'})
}finally{lab.cleanup()}
