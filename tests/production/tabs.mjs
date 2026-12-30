// Two first visits share one browser cookie jar. Return the earlier GET
// only after the other tab's save has committed on a different replica.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { eventually } from '../support.mjs'
import { replica, storage } from './lab.mjs'
import { proxy } from './proxy.mjs'

const delayed='/records/blue-hour?tab=early'
const button='button[data-save="blue-hour"]'
const count=(db,table)=>db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n

async function run(lab,tls,browser,engines,js,lost,pruned){
  const store=storage(lab.home)
  const servers=[],contexts=[],errors=[],posts=[]
  let release,shop,held=0,intercept=0,documents=0,clicked=0,initial,icons=0,http2=0,blockedScripts=0
  const blocked=new Promise(resolve=>{release=resolve})
  const front=await proxy(tls,lab.assets,{
    monitor:{delayPage(req,headers){
      if(req.url!==delayed)return
      if(req.headers.cookie||!headers['set-cookie']||headers['x-trial-replica']!=='A-'+engines[0])intercept++
      held++
      return blocked
    }},
    observe(req,status,upstream){
      if(req.httpVersionMajor===2)http2++
      if(req.method==='POST')posts.push({path:req.url,status,...upstream})
      if(status===404&&req.url==='/favicon.ico')icons++
      if(req.method==='GET'&&req.headers.accept?.includes('text/html'))documents++
    }
  })
  const open=async(name,engine)=>{
    const s=await replica(lab.builds[name],engine,store,front.origin,{generation:servers.length+1,metrics:true})
    servers.push(s)
    return s
  }
  async function visit(page,path,version){
    const resp=await page.goto(front.origin+path)
    assert.equal(resp.status(),200)
    const h=resp.headers()
    assert.equal(h['x-trial-replica'],version)
    assert.match(h['cache-control'],/no-store/)
    if(js)await page.locator('html[data-bless-ready="true"]').waitFor()
    return Number(await page.locator('.counter').innerText())
  }
  async function profile(){
    const c=await browser.newContext({ignoreHTTPSErrors:true,javaScriptEnabled:js})
    contexts.push(c)
    c.setDefaultTimeout(8000)
    c.on('page',p=>p.on('pageerror',err=>errors.push(err.message)))
    c.on('request',req=>{
      if(new URL(req.url()).origin!==front.origin)errors.push('Unexpected origin')
      if(req.method()==='POST')clicked++
    })
    c.on('requestfailed',req=>{
      const reason=req.failure()?.errorText
      if(!js&&reason==='csp'&&req.method()==='GET'&&/^\/_bless\/[^/]+\.js$/.test(new URL(req.url()).pathname)){
        blockedScripts++
      }else errors.push('Request failed '+reason)
    })
    return c
  }
  try{
    const a=await open('A',engines[0]),b=await open('B',engines[1])
    front.route(a)
    const user=await profile(),other=await profile()
    const slow=await user.newPage(),fast=await user.newPage(),guest=await other.newPage()
    const late=visit(slow,delayed,a.instance)
    late.catch(()=>{})
    await eventually(()=>held===1,6000)
    assert.equal(intercept,0)
    assert.equal((await user.cookies()).length,0)
    assert.equal(await visit(fast,'/',a.instance),0)
    const current=async()=>((await user.cookies(front.origin)).find(p=>p.name==='runout'))?.value
    initial=await current()
    assert.ok(/^[0-9a-f]{48}$/.test(initial))
    assert.equal(await visit(guest,'/saved',a.instance),0)
    shop=new DatabaseSync(store.shop,{timeout:1500})
    assert.equal(count(shop,'pending_shelves'),3)
    assert.equal(count(shop,'sessions'),0)
    shop.exec(`CREATE TABLE observed(session TEXT, slug TEXT);
      CREATE TRIGGER first_insert AFTER INSERT ON picks BEGIN
        INSERT INTO observed VALUES(new.session,new.slug);
      END;`)
    front.route(b)
    if(lost){
      await fast.setExtraHTTPHeaders({'x-trial-hold':'after'})
      store.gate.exec('BEGIN IMMEDIATE')
    }
    const save=Promise.all([
      fast.waitForResponse(r=>r.request().method()==='POST'),
      fast.waitForEvent('requestfinished',r=>r.method()==='POST'),
      fast.locator(button).first().click()
    ])
    save.catch(()=>{})
    if(lost){
      const flag=store.markers.prepare("SELECT phase FROM reached WHERE operation='first'")
      try{
        await eventually(()=>flag.get()?.phase==='after',5000)
        assert.equal(count(shop,'observed'),1)
        assert.equal(front.pending(b),1)
        front.route(a)
        await b.kill()
      }finally{if(store.gate.isTransaction)store.gate.exec('ROLLBACK')}
    }
    const [reply,done]=await save
    assert.equal(done,reply.request())
    assert.equal(reply.status(),lost?502:js?200:303)
    // WebKit omits the replica header on a native redirect. Check the
    // proxy's actual upstream as well as the browser's follow-up GET.
    const by=reply.headers()['x-trial-replica']
    if(!by)assert.ok(reply.status()===303&&!js&&browser.browserType().name()==='webkit')
    else assert.equal(by,b.instance)
    await eventually(()=>posts.length===1)
    const gateway=lost&&b.engine==='standalone'
    assert.deepEqual(posts[0],{path:'/',status:reply.status(),...gateway?{}:{instance:b.instance,engine:b.engine}})
    if(reply.status()===303){
      assert.equal(new URL(reply.headers().location,front.origin).href,front.origin+'/')
      const next=reply.request().redirectedTo()
      assert.equal(next?.url(),front.origin+'/')
      assert.equal(next.method(),'GET')
      const page=await next.response()
      assert.equal(page.status(),200)
      assert.equal(page.headers()['x-trial-replica'],b.instance)
    }
    if(lost){
      await fast.setExtraHTTPHeaders({})
      await fast.getByRole('heading',{name:'Could not confirm your submission'}).waitFor()
    }else{
      await fast.locator(button+'[aria-pressed="true"]').first().waitFor()
      assert.equal(await fast.locator('.counter').innerText(),'1')
    }
    assert.ok(initial===await current(),'Identity changed before the late GET')
    const verify=()=>{
      assert.equal(count(store.db,'executions'),1)
      assert.equal(count(shop,'sessions'),1)
      for(const table of ['observed','first_saves','picks']){
        assert.equal(count(shop,table),1)
        const row=shop.prepare('SELECT session,slug FROM '+table).get()
        assert.ok(row.session===initial&&row.slug==='blue-hour','Saved to the wrong shelf')
      }
    }
    verify()
    release()
    assert.equal(await late,0,'An earlier response shows the pre-save view')
    const overwritten=await current()!==initial
    assert.ok(overwritten,'The delayed visit must arrive last')
    const stale=await current()
    assert.ok(/^[0-9a-f]{48}$/.test(stale))
    // Model a shopper who returns after cleanup has removed the unused
    // reservation. The committed shelf and its cookie remain valid.
    let removed=0
    if(pruned){
      const expire=shop.prepare('UPDATE pending_shelves SET expires=0 WHERE id=?')
      assert.equal(expire.run(stale).changes,1)
      removed=shop.prepare('DELETE FROM pending_shelves WHERE id=? AND expires<=unixepoch()').run(stale).changes
      assert.equal(removed,1)
      verify()
    }
    const replacement=lost?await open('B',engines[1]):b
    front.route(replacement)
    const latest=await visit(fast,'/saved',replacement.instance)
    front.route(a)
    const rollback=await visit(slow,'/saved',a.instance)
    const second=await visit(guest,'/saved',a.instance)
    const observed={engines,js,lost,pruned,removed,committed:count(shop,'observed'),status:reply.status(),latest,rollback,second}
    console.log('Concurrent tabs',JSON.stringify(observed))
    assert.equal(latest,1,'The delayed first visit must not hide the committed record on B')
    assert.equal(rollback,1,'Both tabs must still find the record on A')
    assert.equal(second,0)
    const recovered=await current()===initial
    assert.ok(recovered,'Reconcile the original key without replay')
    const tabs=(await user.cookies(front.origin)).filter(c=>/^runout_tab_[0-9a-f]{24}$/.test(c.name))
    assert.equal(tabs.length,1)
    assert.ok(tabs[0].value===initial&&tabs[0].secure&&tabs[0].httpOnly&&tabs[0].sameSite==='Lax')
    for(const page of [fast,slow])await page.locator(button+'[aria-pressed="true"]').first().waitFor()
    // A surviving tab cookie is a credential for this shelf only while
    // the session itself remains valid. Expiry must hide the old record.
    let expired
    if(pruned){
      assert.equal(shop.prepare('UPDATE sessions SET expires=0 WHERE id=?').run(initial).changes,1)
      expired=await visit(fast,'/saved',a.instance)
      assert.equal(expired,0)
      assert.ok(await current()!==initial)
      for(const item of await user.cookies(front.origin))assert.ok(item.value!==initial)
    }
    for(const c of contexts)await c.close()
    verify()
    assert.deepEqual(errors,[])
    assert.equal(held,1)
    assert.equal(intercept,0)
    assert.equal(clicked,1)
    assert.equal(posts.length,1)
    assert.equal(posts[0].path,'/')
    assert.equal(posts[0].status,reply.status())
    const p=front.stats
    assert.equal(http2,p.requests)
    assert.equal(p.statuses[404]??0,icons)
    assert.equal(p.requests,p.completed)
    assert.equal(p.incomplete+p.wrongEngine,0)
    assert.ok(Object.keys(p.statuses).every(s=>['200','303','304','404','502'].includes(s)))
    assert.equal(p.statuses[502]??0,Number(lost))
    assert.equal(p.failed,Number(lost&&engines[1]==='standalone'))
    assert.equal(p.posts,1)
    assert.equal(p.forwardedPosts,1)
    return {...observed,clicked,held,overwritten,recovered,expired,documents,http2,icons,posts,blockedScripts,
      executions:count(store.db,'executions'),readinessRequests:servers.length,proxy:p}
  }finally{
    release()
    await Promise.allSettled(contexts.map(c=>c.close()))
    await front.close()
    try{await Promise.all(servers.map(s=>s.close()))}
    finally{shop?.close();store.close()}
  }
}

export async function sharedTabs(lab,tls,browser,matrix){
  const cases=[]
  for(const engines of matrix)for(const js of [true,false])for(const lost of [false,true]){
    for(const pruned of [false,true])cases.push(await run(lab,tls,browser,engines,js,lost,pruned))
  }
  verifyTabs(cases)
  return cases
}

export function verifyTabs(cases){
  const total={cases:32,requests:0,probes:0,posts:0,acknowledged:0,lost:0,pruned:0,effects:0}
  assert.equal(cases.length,total.cases)
  const engines=['blood','standalone']
  for(const a of engines)for(const b of engines)for(const js of [true,false])for(const lost of [false,true])for(const pruned of [false,true]){
    const row=cases.find(r=>r.engines.join('/')===a+'/'+b&&r.js===js&&r.lost===lost&&r.pruned===pruned)
    assert.ok(row,'Missing simultaneous first visits '+[a,b,js,lost,pruned].join('/'))
    const {proxy:p}=row
    const failure=Number(lost&&b==='standalone')
    const status=lost?502:js?200:303
    assert.equal(row.status,status)
    assert.equal(row.removed,Number(pruned))
    assert.equal(row.expired,pruned?0:undefined)
    assert.deepEqual([row.held,row.overwritten,row.recovered],[1,true,true])
    assert.deepEqual([row.latest,row.rollback,row.second],[1,1,0])
    assert.deepEqual([row.committed,row.executions,row.clicked,p.posts,p.forwardedPosts],[1,1,1,1,1])
    const A='A-'+a,B='B-'+b
    assert.deepEqual(row.posts,[{path:'/',status,...failure?{}:{instance:B,engine:b}}])
    assert.equal(row.readinessRequests,lost?3:2)
    assert.equal(row.http2,p.requests)
    assert.ok(Number.isSafeInteger(row.blockedScripts)&&row.blockedScripts>=0&&(!js||!row.blockedScripts))
    assert.ok(Number.isSafeInteger(row.documents)&&row.documents>=6)
    assert.deepEqual([p.incomplete,p.failed,p.wrongEngine,p.completed],[0,failure,0,p.requests])
    assert.equal(p.forwarded+p.assets,p.requests)
    assert.ok(p.routed[A]>=5&&p.routed[B]>=2)
    assert.equal(Object.keys(p.routed).length,2)
    assert.equal(p.routed[A]+p.routed[B],p.forwarded)
    assert.deepEqual(p.engines,{[A]:p.routed[A],[B]:p.routed[B]-failure})
    assert.equal(p.statuses[404]??0,row.icons)
    assert.equal(p.statuses[303]??0,Number(!lost&&!js))
    assert.equal(p.statuses[502]??0,Number(lost))
    assert.ok(Object.entries(p.statuses).every(([k,n])=>
      ['200','303','304','404','502'].includes(k)&&Number.isSafeInteger(n)&&n>0))
    assert.equal(Object.values(p.statuses).reduce((n,c)=>n+c,0),p.completed)
    total.requests+=p.requests
    total.probes+=row.readinessRequests
    total.posts+=p.posts
    total.acknowledged+=Number(!lost)
    total.lost+=Number(lost)
    total.pruned+=row.removed
    total.effects+=row.committed
  }
  return total
}
