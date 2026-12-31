import assert from 'node:assert/strict'
import { Agent, request } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { now, shortInterval, stamp } from '../clock.mjs'
import { percentile, round } from '../measure.mjs'

// The timer includes the success redirect. Validate the rendered result
// and committed row independently, after stopping the timer for each write.
export async function writes(server,path,{posts,warmPosts},sample) {
  const agent=new Agent({keepAlive:true,maxSockets:1})
  const url=new URL('/cart',server.url)
  assert.equal(url.hostname,'127.0.0.1')
  const db=new DatabaseSync(path)
  const read=db.prepare('SELECT quantity FROM cart WHERE id=1')
  const reset=db.prepare('UPDATE cart SET quantity=1 WHERE id=1')
  async function send(value) {
    const headers={'Accept-Encoding':'identity'}
    const body=value?'quantity='+value:''
    if(value)Object.assign(headers,{
      'Content-Type':'application/x-www-form-urlencoded','Content-Length':String(body.length),
      'Origin':server.url,'Sec-Fetch-Site':'same-origin'
    })
    return new Promise((resolve,reject)=>{
      const req=request(url,{agent,method:value?'POST':'GET',headers},res=>{
        let html=''
        res.setEncoding('utf8')
        res.on('data',part=>html+=part)
        res.on('error',reject)
        res.on('end',()=>{
          if(!res.complete||res.headers['x-bless-engine']!==server.engine)return reject(Error('Incomplete cart reply'))
          resolve({status:res.statusCode,location:res.headers.location,html})
        })
      })
      req.on('error',reject)
      const timer=setTimeout(()=>req.destroy(Error('Timed out verifying cart')),5000)
      req.on('close',()=>clearTimeout(timer))
      req.end(body)
    })
  }
  async function run(total) {
    const rows=[]
    const before=stamp()
    let stored=1
    reset.run()
    for(let i=0;i<total;i++){
      const value=['7','0','3','abc'][i%4]
      const ok=i%2===0
      const begin=now()
      const post=await send(value)
      if(ok){
        assert.equal(post.status,303)
        assert.equal(post.location,'/cart')
        stored=Number(value)
      }else assert.equal(post.status,422)
      const final=ok?await send():post
      const end=now()
      assert.equal(final.status,ok?200:422)
      assert.equal(read.get().quantity,stored)
      assert(final.html.includes('<p id="amount">'+stored+'</p>'))
      assert.equal(final.html.includes('Enter one digit from 1 to 9'),!ok)
      rows.push([value,post.status,stored,round(end-begin)])
    }
    const results={...shortInterval(before,stamp(),{total}),rows}
    for(const [name,status] of [['valid',303],['invalid',422]]){
      const numbers=rows.filter(r=>r[1]===status).map(r=>r[3])
      results[name]={count:numbers.length,p50:percentile(numbers,50),p95:percentile(numbers,95),p99:percentile(numbers,99)}
    }
    results.requests=total+results.valid.count
    return results
  }
  try{
    const warmup=await run(warmPosts)
    const windows=[],before=sample?.()
    for(let i=0;i<3;i++)windows.push(await run(posts))
    return {warmup,windows,...(sample?{before,after:sample()}:{})}
  }finally{
    agent.destroy()
    reset.run()
    db.close()
  }
}
