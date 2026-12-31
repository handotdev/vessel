// One outstanding HTTP/1.1 request per client. Give each group its own
// worker so load generation can use more than a single core at 48 clients.
import assert from 'node:assert/strict'
import { Agent, request } from 'node:http'
import { once } from 'node:events'
import { parentPort, workerData, isMainThread, Worker } from 'node:worker_threads'
import { setTimeout as wait } from 'node:timers/promises'
import { now, stamp, checkElapsed } from '../clock.mjs'
import { addTimings, round, median } from '../measure.mjs'

const headers={'Accept-Encoding':'identity'}
const kinds=['catalog','search','signedIn','anonymous','cart']

export function step(offset) {
  const at=offset%200
  // Interleave instead of batching the slow and fast routes.
  const n=at%10
  if(n<5){
    const i=Math.floor(at/10)*5+n
    const id=20*i+1
    return [0,'/catalog/'+(i+1),'<li data-item="'+id+'">','<li data-item="'+(id+19)+'">']
  }
  if(n<7)return [1,'/search?q=Trail&category=gear','<h1>Search</h1>','<li data-item="381">']
  if(n===7)return at%20===7?[2,'/account','<p id="user">Violet Finch</p>','', 'violet','Fern Pine']:
    [2,'/account','<p id="user">Fern Pine</p>','', 'fern','Violet Finch']
  if(n===8)return [3,'/account','<p id="user">Sign in</p>']
  return [4,'/cart','<p id="amount">1</p>','name="quantity"']
}

function client({url,engine,offset,clients},index) {
  const agent=new Agent({keepAlive:true,maxSockets:1})
  const cycle=Array.from({length:200},(_,i)=>{
    const [kind,path,match,extra='',sid,forbidden]=step(i)
    const options={agent,path,headers:sid?{...headers,cookie:'sid='+sid}:headers}
    return {kind,options,match,extra,forbidden}
  })
  const base=new URL(url)
  assert.equal(base.hostname,'127.0.0.1')
  assert.equal(base.protocol,'http:')
  const first=Math.floor(200*(offset+index)/clients)
  return {
    close:()=>agent.destroy(),
    async run(start,ms,windows,quota=Infinity) {
      const stop=start+ms*windows
      const values=[]
      let turn=first,finished=start,begin,maxGap=0,longest,slow=0
      const last=first+quota
      while(turn<last&&(begin=now())<stop){
        maxGap=Math.max(maxGap,begin-finished)
        const {kind,options,match,extra,forbidden}=cycle[turn++%200]
        const window=Math.max(0,Math.floor((begin-start)/ms))
        const [received,end,bytes]=await new Promise((resolve,reject)=>{
          const req=request(base,options,res=>{
            const received=now()
            let data=''
            res.setEncoding('utf8')
            res.on('data',chunk=>data+=chunk)
            res.on('error',reject)
            res.on('end',()=>{
              const end=now()
              if(end-begin>=50)slow++
              if(!longest||end-begin>longest.ms){
                longest={ms:round(end-begin),at:round(begin-start),headers:round(received-begin),kind:kinds[kind]}
                addTimings(longest,res.headers['server-timing'])
              }
              if(!res.complete || res.statusCode!==200 || res.headers['x-bless-engine']!==engine ||
                  res.headers['content-encoding']||!data.includes('Vessel Outfitters')||!data.includes(match)||
                  !data.includes(extra)||!data.trimEnd().endsWith('</html>')||
                  (forbidden&&data.includes(forbidden))||
                  (kind!==2&&(data.includes('Violet Finch')||data.includes('Fern Pine')))){
                reject(Error('Unexpected '+engine+' '+kinds[kind]+' response '+res.statusCode))
              }else resolve([received,end,Buffer.byteLength(data)])
            })
          })
          req.on('error',reject)
          const timer=setTimeout(()=>req.destroy(Error('Store request exceeded 5 seconds')),5000)
          req.on('close',()=>clearTimeout(timer))
          req.end()
        })
        values.push(window,kind,Math.round((received-begin)*1000),Math.round((end-begin)*1000),
          Math.round((end-start)*1000),bytes)
        finished=end
      }
      return {finished,longest,slow,dispatchGap:round(maxGap),values:Uint32Array.from(values)}
    }
  }
}

// Equal work for the memory check. Reuse the same client, data checks,
// interleaving and keep-alive sockets, but stop at a whole number of cycles.
export function fixedClients({url,engine},clients) {
  assert([1,12,48].includes(clients))
  const group=Array.from({length:clients},(_,i)=>client({url,engine,offset:0,clients},i))
  return {
    close:()=>group.forEach(lane=>lane.close()),
    async read(perClient) {
      assert(Number.isSafeInteger(perClient)&&perClient>0&&perClient<=24000&&perClient%200===0)
      const start=now()
      const rows=await Promise.all(group.map(lane=>lane.run(start,Infinity,1,perClient)))
      const totals=[0,0,0,0,0]
      let slow=0
      for(const row of rows){
        assert.equal(row.values.length,perClient*6)
        for(let i=1;i<row.values.length;i+=6)totals[row.values[i]]++
        slow+=row.slow
      }
      return {requests:clients*perClient,totals,slow}
    }
  }
}

if(!isMainThread&&workerData?.store){
  const lanes=Array.from({length:workerData.count},(_,i)=>client(workerData,i))
  parentPort.on('message',async ({start,ms,windows})=>{
    if(!start){
      for(const lane of lanes)lane.close()
      parentPort.close()
      return
    }
    try {
      while(now()<start)await wait(Math.max(1,start-now()-1))
      const rows=await Promise.all(lanes.map(lane=>lane.run(start,ms,windows)))
      parentPort.postMessage(rows,rows.map(row=>row.values.buffer))
    }catch(error){throw Error('Store load client failed',{cause:error})}
  })
  parentPort.postMessage('ready')
}

function summarizeWindow(groups){
  const us=groups.latency.sort((a,b)=>a-b)
  const headers=groups.headers.sort((a,b)=>a-b)
  const quantile=(a,p)=>round(a[Math.ceil(a.length*p/100)-1]/1000)
  assert(us.length>0)
  return {requests:us.length,p50:quantile(us,50),p95:quantile(us,95),p99:quantile(us,99),
    headersP95:quantile(headers,95),bytes:groups.bytes}
}

export function aggregate(rows,ms,windows) {
  const group=()=>({latency:[],headers:[],bytes:0})
  const slices=Array.from({length:windows},()=>({all:group(),routes:kinds.map(group),last:0}))
  for(const {values} of rows){
    assert.equal(values.length%6,0)
    for(let i=0;i<values.length;i+=6){
      const sample=slices[values[i]]
      for(const set of [sample.all,sample.routes[values[i+1]]]){
        set.headers.push(values[i+2])
        set.latency.push(values[i+3])
        set.bytes+=values[i+5]
      }
      sample.last=Math.max(sample.last,values[i+4]/1000)
    }
  }
  if(slices.some(s=>s.all.latency.length===0)){
    const stalled=slices.map(s=>({count:s.all.latency.length,lastMs:s.last,
      longestMs:s.all.latency.reduce((a,b)=>Math.max(a,b),0)/1000}))
    const gaps=rows.map(r=>r.dispatchGap)
    throw Error('No requests in a timed window '+JSON.stringify({ms,stalled,gaps,longest:rows.map(r=>r.longest).filter(Boolean).sort((a,b)=>b.ms-a.ms).slice(0,3)}))
  }
  return slices.map(({all,routes,last},i)=>{
    const duration=round(Math.max(ms,last-i*ms))
    return {...summarizeWindow(all),elapsedMs:round(duration),rps:round(all.latency.length*1000/duration),
      routes:Object.fromEntries(routes.map((row,j)=>[kinds[j],row.latency.length?summarizeWindow(row):{requests:0}]))}
  })
}

export async function measureReads(server,clients,config,meter) {
  const workers=[]
  const perWorker=12
  function receive(worker){
    return once(worker,'message').then(([value])=>value)
  }
  try {
    const ready=[]
    for(let offset=0;offset<clients;offset+=perWorker){
      const count=Math.min(perWorker,clients-offset)
      const worker=new Worker(new URL(import.meta.url),{workerData:{
        store:true,url:server.url,engine:server.engine,offset,clients,count}})
      workers.push(worker)
      ready.push(receive(worker))
    }
    assert.ok((await Promise.all(ready)).every(v=>v==='ready'))
    async function batch(ms,windows) {
      const before=stamp()
      const start=before.at+30
      const rows=(await Promise.all(workers.map(worker=>{
        const response=receive(worker)
        worker.postMessage({start,ms,windows})
        return response
      }))).flat()
      const after=stamp()
      assert.equal(rows.length,clients)
      checkElapsed(after.at-before.at,after.wall-before.wall,{clients,ms})
      const duration=Math.max(...rows.map(r=>r.finished))-start
      assert(duration>=ms*windows-1&&duration<=ms*windows+5100)
      return {rows,duration:round(duration),wallMs:after.wall-before.wall,elapsedMs:round(after.at-before.at)}
    }
    const warm=await batch(config.warmMs,1)
    const before=meter.sample(server)
    const start=process.cpuUsage()
    const sample=await batch(config.ms,config.windows)
    const driver=process.cpuUsage(start)
    const after=meter.sample(server)
    assert.deepEqual(after.pids,before.pids)
    const windows=aggregate(sample.rows,config.ms,config.windows)
    const requests=windows.reduce((sum,w)=>sum+w.requests,0)
    const cpuUs=round(1000*(after.cpuMs-before.cpuMs)/requests)
    assert(cpuUs>0)
    const stats={requests,cpuUs,rssMiB:after.rssMiB,fds:after.fds}
    for(const field of ['p50','p95','p99','headersP95','rps'])stats[field]=median(windows.map(w=>w[field]))
    const {duration,wallMs,elapsedMs}=sample
    return {stats,windows,duration,wallMs,elapsedMs,clients,before,after,
      maxDispatchGap:Math.max(...sample.rows.map(r=>r.dispatchGap)),
      over50ms:sample.rows.reduce((n,r)=>n+r.slow,0),
      slowest:sample.rows.map(r=>r.longest).filter(Boolean).sort((a,b)=>b.ms-a.ms).slice(0,3),
      driverCpuMs:round((driver.user+driver.system)/1000),warmup:aggregate(warm.rows,config.warmMs,1)[0]}
  }finally{
    await Promise.all(workers.map(worker=>worker.terminate()))
  }
}
