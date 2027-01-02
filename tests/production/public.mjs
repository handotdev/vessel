import assert from 'node:assert/strict'
import { liveOnlyBaseline } from './baseline.mjs'
import { cookie, nav, owner } from './lab.mjs'

// Vary the signed-in positions without changing the workload. Each 64
// groups visit all 8 x 8 choices exactly once. HTML stays on even slots.
function signedSlot(n){
  const pair=(37*Math.floor(n/16)+11)%64
  const slot=n%16
  return slot===2*(pair%8)||slot===2*Math.floor(pair/8)+1
}

// The release workload always uses seven public pairs then a signed pair.
// The alternate schedules and delivery modes are for diagnosis only.
export function publicReads(lab,front,server,users,options={}) {
  const {dataFirst=false,live=false,files=false,varied=false,dynamic=false,signedInterval=16}=options
  const {name,embeddedId,id}=server.build
  const packed=lab.report.builds[name]
  const expectedId=server.engine==='standalone'?embeddedId:id
  const legacy=server.engine==='standalone' && name==='A' && liveOnlyBaseline(packed)
  const tracks=Array.from({length:24},(_,i)=>({number:i+1,title:'Side '+(i<12?'A':'B')+' track '+(i%12+1)}))
  const list='<ol>'+tracks.map(r=>'<li>'+r.title+'</li>').join('')+'</ol>'
  const counts={},signed=new Set()
  let begun=0,verified=0,prerendered=0
  async function next(){
    const n=begun++
    // Each interval ends with a signed HTML and data pair. Only the
    // same-package diagnostic may choose a different interval.
    const personal=varied?signedSlot(n):n%signedInterval>=signedInterval-2
    const index=Math.floor(n/signedInterval)%users
    // Diagnostic control only. Both releases can serve the same public
    // file in Blood. This gives V8 identical gaps between signed-in reads.
    if(files&&!personal){
      const reply=await front.send('/probe.txt',{headers:{accept:'text/plain'}})
      assert.equal(reply.status,200)
      assert.equal(reply.instance,server.instance)
      assert.equal(reply.headers['x-bless-engine'],server.engine)
      assert.equal(reply.headers['set-cookie'],undefined)
      assert.equal(reply.body,'vessel-public\n')
      counts.publicFile=(counts.publicFile??0)+1
      verified++
      return {mode:'publicFile',status:reply.status,instance:reply.instance}
    }
    const html=personal&&dataFirst?n%2===1:n%2===0
    const reader=personal?owner(index):'public-listener'
    const mode=(personal?'private':'public')+(html?'Html':'Data')
    const headers={accept:html?'text/html':nav}
    if(personal){headers.cookie=cookie(index);signed.add(index)}
    else if(live)headers['x-trial-live']='1'
    const r=await front.send('/notes',{headers})
    assert.equal(r.status,200)
    assert.equal(r.instance,server.instance)
    assert.equal(r.headers['x-bless-engine'],server.engine)
    assert.match(r.headers['cache-control'],/no-store/)
    assert.equal(r.headers['set-cookie'],undefined)
    const built=r.headers['x-bless-cache']==='prerender'
    assert.equal(built,!legacy&&!personal&&!live&&!dynamic,mode+' delivery for '+server.instance)
    if(built)prerendered++
    for(const found of r.body.matchAll(/private-member-\d+|public-listener/g))assert.equal(found[0],reader)
    if(html){
      assert.match(r.headers['content-type'],/text\/html/)
      assert.ok(r.body.includes('<h1>'+reader+'</h1>'+list))
    }else{
      const parsed=JSON.parse(r.body)
      assert.equal(parsed.build,expectedId)
      assert.deepEqual(parsed.data,{reader,tracks})
    }
    counts[mode]=(counts[mode]??0)+1
    verified++
    return {mode,status:r.status,instance:r.instance,timing:r.headers['server-timing']}
  }
  function verify(){
    assert.equal(begun,verified)
    assert.equal(front.stats.forwarded,verified)
    assert.equal(front.stats.completed,verified)
    assert.equal(front.stats.incomplete,0)
    assert.equal(front.stats.failed,0)
    assert.equal(front.stats.wrongEngine,0)
    assert.equal(front.stats.posts,0)
    return {setup:0,verified,identities:signed.size,submitted:0,shopSessions:0,journal:0,shopEffects:0,
      counts,prerendered,live:verified-prerendered-(counts.publicFile??0),statuses:{200:verified},proxy:front.stats}
  }
  return {next,verify}
}
