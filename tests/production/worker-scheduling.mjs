// A synchronous handler occupies one V8 worker until the controller releases
// a real SQLite barrier. Other shoppers must be able to use an idle worker.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { connect } from 'node:net'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { eventually } from '../support.mjs'
import { cookie, nav, owner, prepare, replica, storage } from './lab.mjs'
import { certificate, proxy } from './proxy.mjs'

async function independentReads(lab,tls,workers){
  const store=storage(lab.home,9)
  const {db,gate,markers}=store
  const front=await proxy(tls,lab.assets)
  const path=join(store.folder,'worker-timing.jsonl')
  const checks=[],replies=[]
  let server,stopped=false
  const count=(table,id)=>db.prepare('SELECT count(*) AS n FROM '+table+' WHERE operation=?').get(id).n
  const hold=markers.prepare('SELECT phase FROM reached WHERE operation=?')
  const headers=i=>({cookie:cookie(i),accept:nav})
  async function account(i,revision,extra){
    const response=await front.send('/account',{headers:headers(i),...extra})
    assert.equal(response.status,200)
    assert.equal(response.instance,server.instance)
    assert.match(response.headers['cache-control'],/private, no-store/)
    assert.deepEqual(JSON.parse(response.body).data,{owner:owner(i),revision})
    const id=response.headers['x-vessel-request-id']
    assert.match(id,/^[1-9][0-9]*$/)
    replies.push({id,method:extra?'POST':'GET'})
    return id
  }
  try{
    server=await replica(lab.builds.B,'standalone',{...store,env:{...store.env,VESSEL_TRACE_FILE:path}},
      front.origin,{workers,metrics:'workers'})
    front.route(server)
    for(let i=0;i<workers;i++)await account(i%9,0)
    let revision=0
    for(const phase of ['before','after']){
      const operation='case-'+phase
      gate.exec('BEGIN IMMEDIATE')
      const launched=performance.now()
      const write=account(0,revision+1,{form:{operation,revision,expectedOwner:owner(0)},
        headers:{...headers(0),'x-trial-hold':phase}})
      write.catch(()=>{})
      const readers=[]
      let timer,opened,until
      function release(){
        if(!gate.isTransaction)return
        until=performance.now()
        gate.exec('ROLLBACK')
      }
      try{
        await eventually(()=>hold.get(operation),800)
        assert.equal(hold.get(operation).phase,phase)
        assert.equal(count('executions',operation),1)
        assert.equal(count('attempts',operation),1)
        assert.equal(count('journal',operation),Number(phase==='after'))
        opened=performance.now()
        // Bound the barrier even when a regression queues a read on the
        // occupied worker. The other visitors arrive one at a time.
        timer=setTimeout(release,500)
        for(let i=1;i<=8;i++){
          const start=performance.now()
          const id=await account(i,0)
          readers.push({id,served:gate.isTransaction,elapsed:performance.now()-start})
        }
        if(gate.isTransaction)await wait(Math.max(0,opened+500-performance.now()))
      }finally{
        clearTimeout(timer)
        release()
      }
      const id=await write
      assert(until-launched<1300,'The barrier expired before the test driver released it')
      assert(until-opened>=490)
      assert.equal(count('journal',operation),1)
      assert.equal(count('attempts',operation),1)
      assert.equal(count('executions',operation),1)
      revision++
      // Once the reply arrives, every worker must be eligible again.
      const ready=[]
      for(let i=0;i<workers;i++)ready.push(await account(0,revision))
      await account(1,0)
      checks.push({phase,id,readers,ready})
    }
    await server.close()
    stopped=true
    const trace=readFileSync(path,'utf8').trim().split('\n').map(s=>JSON.parse(s))
    const byId=new Map(trace.map(x=>[x.requestId,x]))
    assert.equal(byId.size,trace.length)
    assert.equal(trace.length,replies.length+1)
    assert.equal(new Set(replies.map(x=>x.id)).size,replies.length)
    assert.equal(trace.filter(x=>x.method==='POST').length,2)
    for(const {id,method} of replies){
      const entry=byId.get(id)
      assert.equal(entry.method,method)
      assert.equal(entry.status,200)
      assert(Number.isInteger(entry.worker)&&entry.worker>=0&&entry.worker<workers)
    }
    const {requests,completed,failed,posts,forwardedPosts,incomplete,wrongEngine}=front.stats
    assert.deepEqual([requests,completed,failed,posts,forwardedPosts,incomplete,wrongEngine],
      [replies.length,replies.length,0,2,2,0,0])
    for(const table of ['executions','attempts','journal'])assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,2)
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    const cases=checks.map(({phase,id,readers,ready})=>{
      const writer=byId.get(id).worker
      const served=readers.filter(r=>r.served).length
      const onWriter=readers.filter(r=>byId.get(r.id).worker===writer).length
      const slowestMs=Math.round(1000*Math.max(...readers.map(r=>r.elapsed)))/1000
      const reused=new Set(ready.map(id=>byId.get(id).worker)).size
      return {phase,writer,served,onWriter,reused,slowestMs}
    })
    return {workers,requests,posts,forwardedPosts,executions:2,commits:2,cases}
  }finally{
    if(gate.isTransaction)gate.exec('ROLLBACK')
    try{await front.close()}finally{
      try{if(!stopped)await server?.close()}finally{store.close()}
    }
  }
}

// Pipeline the form behind a GET on a single connection. The second job
// starts while the server is completing the previous response. Drop the
// socket after the commit, before the worker can send its first reply.
async function droppedReply(lab,tls,workers){
  const store=storage(lab.home,2)
  const {db,gate,markers}=store
  const front=await proxy(tls,lab.assets)
  const path=join(store.folder,'disconnect.jsonl')
  const rows=file=>readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line))
  const operation='closed-after-commit'
  const find=markers.prepare('SELECT phase FROM reached WHERE operation=?')
  const form=new URLSearchParams({operation,expectedOwner:owner(0),revision:0}).toString()
  const host=new URL(front.origin).host
  const input=[
    'GET /health HTTP/1.1','Host: '+host,'',
    'POST /account HTTP/1.1','Host: '+host,'Origin: '+front.origin,
    'Accept: '+nav,'Cookie: '+cookie(0),'X-Trial-Hold: after',
    'Content-Type: application/x-www-form-urlencoded',
    'Content-Length: '+Buffer.byteLength(form),'',form
  ].join('\r\n')
  let server,socket
  try{
    server=await replica(lab.builds.B,'standalone',{...store,env:{...store.env,VESSEL_TRACE_FILE:path}},
      front.origin,{workers,metrics:true})
    front.route(server)
    socket=connect(server.port,'127.0.0.1')
    await once(socket,'connect')
    let received='',failure
    socket.on('error',e=>{failure=e})
    socket.on('data',chunk=>{received+=chunk})
    gate.exec('BEGIN IMMEDIATE')
    try{
      socket.write(input)
      await eventually(()=>find.get(operation)?.phase==='after'&&received.includes('"member":null'),800)
      assert.match(received,/^HTTP\/1\.1 200 /)
      assert.equal(received.match(/HTTP\/1\.1/g)?.length,1)
      assert.equal(failure,undefined)
      socket.destroy()
      await eventually(()=>rows(server.prefix+'.log').some(r=>r.outcome==='disconnect'),400)
    }finally{gate.exec('ROLLBACK')}

    const ids=[]
    for(let i=0;i<=workers;i++){
      const user=i%2
      const r=await front.send('/account',{headers:{cookie:cookie(user),accept:nav}})
      assert.equal(r.status,200)
      assert.deepEqual(JSON.parse(r.body).data,{owner:owner(user),revision:user?0:1})
      if(i)ids.push(r.headers['x-vessel-request-id'])
    }
    await server.close()
    for(const table of ['executions','attempts','journal']){
      assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,1)
      assert.equal(db.prepare('SELECT operation FROM '+table).get().operation,operation)
    }
    const log=rows(server.prefix+'.log')
    assert.equal(log.length,workers+4)
    assert.equal(log.filter(r=>r.outcome==='disconnect').length,1)
    assert.equal(log.filter(r=>r.outcome==='complete'&&r.status===200).length,workers+3)
    const byId=new Map(rows(path).map(r=>[r.requestId,r]))
    assert.equal(new Set(ids.map(id=>byId.get(id).worker)).size,workers)
    console.log(workers,'workers reused after disconnect, 1 form and 1 change')
  }finally{
    socket?.destroy()
    try{await front.close()}finally{
      try{await server?.close()}finally{store.close()}
    }
  }
}

const lab=prepare({names:['B']})
try{
  const tls=certificate(lab.home)
  const results=[]
  for(const workers of [2,4]){
    const result=await independentReads(lab,tls,workers)
    results.push(result)
    console.log(JSON.stringify(result))
    await droppedReply(lab,tls,workers)
  }
  for(const {workers,cases} of results){
    for(const {phase,served,onWriter,reused} of cases){
      assert.deepEqual({served,onWriter,reused},{served:8,onWriter:0,reused:workers},
        workers+' workers during a pause '+phase+' COMMIT')
    }
  }
}finally{lab.cleanup()}
