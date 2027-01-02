// Loopback only. A local certificate is trusted by this test client alone.
// Like tests/delivery-proxy.mjs, HTTP/2 terminates before the HTTP/1.1 hop.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { Agent, request } from 'node:http'
import { connect, createSecureServer } from 'node:http2'
import { join } from 'node:path'

const hop = new Set(['connection','host','keep-alive','proxy-connection','te','trailer',
  'transfer-encoding','upgrade','forwarded','x-real-ip','x-trial-replica'])
function filtered(headers) {
  const clean = Object.create(null)
  for(const [key,value] of Object.entries(headers))
    if (!key.startsWith(':') && !hop.has(key) && !key.startsWith('x-forwarded-')) clean[key]=value
  return clean
}

// If the whole upstream process dies before sending any headers, the
// gateway owns the error. Never synthesize a successful acknowledgement
// or an engine header. Responses from a surviving Blood listener pass through.
function lostForm(req,res,instance){
  const json=['application/vnd.bless+json','application/vnd.vessel+json'].includes(req.headers.accept)
  const error={status:502,title:'Could not confirm your submission',detail:'Check the page before submitting again.'}
  // A gateway error must stand alone while the upstream is unavailable.
  // A native form replaces the entire document. Suppress the automatic
  // request for /favicon.ico on that error page.
  const body=json?JSON.stringify({error}):
    `<!doctype html><meta charset=utf-8><link rel="icon" href="data:,"><title>502 Bad Gateway</title><main><h1>${error.title}</h1><p>${error.detail}</p><a href="/">Home</a></main>`
  res.writeHead(502,{'cache-control':'no-store',vary:'Accept','x-trial-replica':instance,
    'x-content-type-options':'nosniff','content-length':Buffer.byteLength(body),
    'content-type':(json?'application/json':'text/html')+'; charset=utf-8'}).end(body)
}

export function certificate(home) {
  const dir=join(home,'tls')
  mkdirSync(dir,{mode:0o700})
  writeFileSync(join(dir,'local.cnf'),'[req]\nprompt=no\ndistinguished_name=name\nx509_extensions=ext\n'+
    '[name]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n')
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','2','-config','local.cnf',
    '-keyout','key','-out','cert'],{cwd:dir,stdio:'pipe'})
  return {key:readFileSync(join(dir,'key')),cert:readFileSync(join(dir,'cert'))}
}

export async function proxy(tls,assets=new Map(),{capacity=128,observe,slowFonts=false,monitor}={}) {
  const agent=new Agent({keepAlive:true,maxSockets:capacity,maxFreeSockets:32,timeout:4000})
  const pending=new Map()
  const sockets=new Set()
  const stats={requests:0,forwarded:0,posts:0,forwardedPosts:0,failed:0,wrongEngine:0,assets:0,peak:0,
    routed:{},engines:{},statuses:{},completed:0,incomplete:0}
  let active=[],position=0,inflight=0,hold
  const listener=createSecureServer({...tls,allowHTTP1:true,settings:{maxConcurrentStreams:Math.max(128,capacity)}},(req,res)=>{
    const authority=req.headers[':authority']??req.headers.host
    if(authority!==address) return res.writeHead(421).end()
    stats.requests++
    let handledBy
    res.once('close',()=>{
      observe?.(req,res.writableEnded?res.statusCode:0,handledBy)
      if(!res.writableEnded){stats.incomplete++;return}
      stats.completed++
      stats.statuses[res.statusCode]=(stats.statuses[res.statusCode]??0)+1
    })
    const asset=assets.get(req.url)
    if(asset && ['GET','HEAD'].includes(req.method)){
      stats.assets++
      return res.writeHead(200,{'content-type':asset.type,'content-length':asset.bytes.length,
        'cache-control':'public, max-age=31536000, immutable','x-trial-replica':'assets'}).end(asset.bytes)
    }
    if(req.method==='POST')stats.posts++
    if(!active.length)return res.writeHead(503,{'retry-after':'1','cache-control':'no-store'}).end()
    const upstream=active[position++%active.length]
    stats.routed[upstream.instance]=(stats.routed[upstream.instance]??0)+1
    const barrier=req.method==='POST' && hold
    if(barrier)hold=undefined
    pending.set(upstream,(pending.get(upstream)??0)+1)
    const headers=filtered(req.headers)
    headers.host=address
    let answered=false, finished=false, response
    stats.forwarded++
    if(req.method==='POST')stats.forwardedPosts++
    stats.peak=Math.max(stats.peak,++inflight)
    const done=()=>{
      if(finished)return
      finished=true
      inflight--
      const left=pending.get(upstream)-1
      if(left)pending.set(upstream,left)
      else{
        pending.delete(upstream)
        monitor?.idle?.(upstream)
      }
    }
    const failed=()=>{
      if(finished)return
      done()
      stats.failed++
      if(barrier)barrier.reject(new Error('Interrupted form acknowledgement'))
      if(answered || res.destroyed)res.destroy()
      else if(req.method==='POST')lostForm(req,res,upstream.instance)
      else res.writeHead(502,{'cache-control':'no-store','x-trial-replica':upstream.instance}).end()
    }
    // One incoming request creates one upstream request. Never replay a POST
    // on connection loss, including for requests on reused keep-alive sockets.
    const call=request(upstream.url,{agent,path:req.url,method:req.method,headers},reply=>{
      response=reply
      if(reply.headers['x-bless-engine']!==upstream.engine)stats.wrongEngine++
      stats.engines[upstream.instance]=(stats.engines[upstream.instance]??0)+1
      const next=filtered(reply.headers)
      next['x-trial-replica']=upstream.instance
      if(observe&&req.method==='POST')handledBy={instance:next['x-trial-replica'],engine:reply.headers['x-bless-engine']}
      answered=true
      reply.once('error',failed)
      reply.once('end',done)
      if(barrier){
        // Test-only latch on a *reply*, never a retry or a copy of the
        // submitted form. Native forms redirect. The enhanced response
        // can carry a small JSON snapshot from the new build.
        const pieces=[]
        let length=0
        reply.on('data',chunk=>{
          length+=chunk.length
          if(length<=1024*1024)pieces.push(chunk)
        })
        reply.once('end',async()=>{
          try {
            assert.ok(length<=1024*1024,'Form response exceeded the test limit')
            if(reply.statusCode===303)assert.equal(length,0)
            else{
              assert.equal(reply.statusCode,200)
              assert.match(next['content-type'],/application\/json/)
              assert.ok(length>0)
            }
            await barrier.run(upstream,next,reply.statusCode)
            res.writeHead(reply.statusCode,next).end(Buffer.concat(pieces))
            barrier.resolve()
          } catch(error){res.destroy();barrier.reject(error)}
        })
        return
      }
      // HTTP/2 can close a bodyless stream as soon as it sees the headers.
      // Wait for upstream completion first so an actual aborted response
      // cannot be classified as a successful cache revalidation.
      if(req.method==='HEAD'||reply.statusCode===204||reply.statusCode===304){
        reply.once('end',()=>{if(!res.destroyed)res.writeHead(reply.statusCode,next).end()})
        reply.resume()
        return
      }
      // Delay one real page, including its Set-Cookie headers. The second
      // tab can issue a full request before either page has reached it.
      if(monitor?.delayPage && req.method==='GET'){
        const wait=monitor.delayPage(req,next)
        if(wait){
          wait.then(()=>{if(!res.destroyed){res.writeHead(reply.statusCode,next);reply.pipe(res)}},failed)
          return
        }
      }
      res.writeHead(reply.statusCode,next)
      // Exercise full document transitions while an actual font download
      // is slow, without modifying any shop or framework response bodies.
      if(slowFonts&&req.url.endsWith('.woff2')){
        stats.slowFonts=(stats.slowFonts??0)+1
        setTimeout(()=>{if(!res.destroyed)reply.pipe(res)},180)
      }else reply.pipe(res)
    })
    call.setTimeout(15000,()=>call.destroy())
    call.once('error',failed)
    if(monitor?.post&&req.method==='POST'&&headers.accept==='text/html')
      monitor.post(upstream,req.url,call,()=>response)
    req.once('error',()=>call.destroy())
    res.once('close',()=>{
      if(!res.writableEnded){done();response?.destroy();call.destroy()}
    })
    req.pipe(call)
  })
  listener.on('connection',socket=>{
    sockets.add(socket)
    socket.on('close',()=>sockets.delete(socket))
  })
  listener.listen(0,'127.0.0.1')
  await once(listener,'listening')
  const address='127.0.0.1:'+listener.address().port
  const origin='https://'+address
  const client=connect(origin,{ca:tls.cert,servername:'localhost'})
  await once(client,'connect')
  assert.equal(client.alpnProtocol,'h2')
  const start=(path,{headers={},form,method=form?'POST':'GET'}={})=>{
    const body=form && new URLSearchParams(form).toString()
    const stream=client.request({':authority':address,':path':path,':method':method,...(body!==undefined && {
      'content-type':'application/x-www-form-urlencoded','content-length':Buffer.byteLength(body),origin
    }),...headers})
    stream.setTimeout(18000,()=>stream.destroy(new Error('Test client timed out')))
    stream.end(body)
    return stream
  }
  const send=(path,options)=>new Promise((resolve,reject)=>{
    let status,headers
    const chunks=[]
    const stream=start(path,options)
    stream.once('response',h=>{status=h[':status'];headers=h})
    stream.on('data',part=>chunks.push(part))
    stream.once('error',reject)
    stream.once('aborted',()=>reject(new Error('Interrupted HTTP/2 response')))
    stream.once('end',()=>{
      if(!headers)return reject(new Error('Missing HTTP/2 headers'))
      const bytes=Buffer.concat(chunks)
      resolve({headers,status,body:bytes.toString(),bytes,instance:headers['x-trial-replica']})
    })
  })
  return {origin,start,send,stats,get inflight(){return inflight},
    connections(){
      const count=pool=>Object.values(pool).reduce((n,sockets)=>n+sockets.length,0)
      return {used:count(agent.sockets),free:count(agent.freeSockets)}
    },
    pending:server=>pending.get(server)??0,
    beforeFormAck(run){
      assert.ok(!hold)
      return new Promise((resolve,reject)=>{hold={run,resolve,reject}})
    },
    route(...targets){active=targets;position=0},
    async close(){
      client.destroy()
      for(const socket of sockets)socket.destroy()
      agent.destroy()
      await new Promise(resolve=>listener.close(resolve))
    }}
}
