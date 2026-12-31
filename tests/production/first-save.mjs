// Terminate the writer after the first real INSERT, before the proxy can
// receive any response headers. Until the click, the browser sees only A.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { eventually } from '../support.mjs'
import { nav, replica, storage } from './lab.mjs'
import { proxy } from './proxy.mjs'
import { reservation, sessionKey } from './shelves.mjs'

const save='button[data-save="blue-hour"]'
const form={intent:'save',slug:'blue-hour'}
const count=(db,table)=>db.prepare('SELECT count(*) AS n FROM '+table).get().n

// A normal browser and the direct client both retain exclusively the
// cookies actually delivered to them. Neither can recover a key from SQL.
async function trial(lab,tls,engines,phase,browser,js){
  const contexts=[],servers=[],failures=[],observed=[]
  let blockedScripts=0,http2=0,icons=0
  const front=await proxy(tls,lab.assets,{observe(req,status,upstream){
    if(req.httpVersionMajor===2)http2++
    if(status===404&&req.method==='GET'&&req.url==='/favicon.ico')icons++
    if(req.method==='POST')observed.push({path:req.url,status,http:req.httpVersionMajor,upstream})
  }})
  const store=storage(lab.home)
  const {db,gate,markers}=store
  let shop,notice,posts=0
  function remember(headers){
    assert.equal(notice,undefined)
    assert.equal(headers['x-bless-engine'],engines[1]==='blood'?'blood':undefined)
    notice={by:headers['x-bless-engine']??'gateway',replica:headers['x-trial-replica'],
      mime:headers['content-type'].split(';')[0],cache:headers['cache-control'],vary:headers.vary.toLowerCase()}
    assert.deepEqual(notice,{by:engines[1]==='blood'?'blood':'gateway',replica:'B-'+engines[1],
      mime:js?'application/json':'text/html',cache:'no-store',vary:'accept'})
    assert.equal(headers['retry-after'],undefined)
  }
  const open=async(name,engine)=>{
    const server=await replica(lab.builds[name],engine,store,front.origin,{metrics:true,generation:servers.length+1})
    servers.push(server)
    return server
  }
  async function visit(){
    const context=browser&&await browser.newContext({javaScriptEnabled:js,ignoreHTTPSErrors:true})
    if(context)contexts.push(context)
    const page=context&&await context.newPage()
    let cookie=''
    // A ready document may still be fetching its route index and icon.
    // Wait for observed GETs before replacing it or closing the context.
    // A failed request must still fail this trial.
    const reads=new Set()
    const settled=()=>eventually(()=>{
      assert.equal(reads.size,0,'Pending browser reads: '+[...reads].map(r=>new URL(r.url()).pathname).join(', '))
      return true
    })
    if(page){
      page.setDefaultTimeout(7000)
      page.on('request',r=>{
        if(new URL(r.url()).origin!==front.origin)failures.push('Unexpected origin')
        if(r.method()==='POST')posts++
        if(r.method()==='GET')reads.add(r)
      })
      page.on('pageerror',e=>failures.push(e.message))
      page.on('requestfinished',req=>reads.delete(req))
      page.on('requestfailed',req=>{
        reads.delete(req)
        const reason=req.failure()?.errorText
        if(!js&&reason==='csp'&&req.method()==='GET'&&/^\/_bless\/[^/]+\.js$/.test(new URL(req.url()).pathname))blockedScripts++
        else failures.push([req.method(),req.resourceType(),new URL(req.url()).pathname,reason].join(' '))
      })
    }
    async function navigate(path,want){
      if(page){
        const result=await page.goto(front.origin+path)
        assert.equal(result.status(),200)
        assert.match(result.headers()['cache-control'],/no-store/)
        if(js)await page.locator('html[data-bless-ready="true"]').waitFor()
        await eventually(async()=>{
          assert.deepEqual(await page.evaluate(()=>[...document.fonts].map(f=>f.status)),['loaded','loaded','loaded'])
          return true
        })
        const actual=await page.locator('.counter').innerText()
        assert.equal(actual,String(want),'Visible shelf after '+phase+' crash')
        if(want)assert.equal(await page.locator(save).first().getAttribute('aria-pressed'),'true')
        const all=await context.cookies(front.origin)
        const jar=all.filter(c=>c.name==='runout')
        assert.equal(jar.length,1)
        assert.ok(jar[0].secure&&jar[0].httpOnly&&jar[0].sameSite==='Lax')
        const tabs=all.filter(c=>/^runout_tab_[0-9a-f]{24}$/.test(c.name))
        assert.equal(tabs.length,1)
        assert.ok(tabs[0].secure&&tabs[0].httpOnly&&tabs[0].sameSite==='Lax'&&tabs[0].value===jar[0].value)
        cookie='runout='+jar[0].value+'; '+tabs[0].name+'='+tabs[0].value
        await settled()
      }else{
        const response=await front.send(path,{headers:{accept:'text/html',cookie}})
        assert.equal(response.status,200)
        assert.match(response.headers['cache-control'],/no-store/)
        const set=response.headers['set-cookie']
        if(set)cookie=reservation(response.headers,{previous:cookie})
      }
    }
    async function state(){
      const response=await front.send('/saved',{headers:{accept:nav,cookie}})
      assert.equal(response.status,200)
      assert.equal(response.headers['set-cookie'],undefined)
      assert.match(response.headers['cache-control'],/no-store/)
      assert.doesNotMatch(response.body,/runout=|INSERT INTO picks|[0-9a-f]{48}/)
      return JSON.parse(response.body).data.initial
    }
    async function click(hold){
      const headers=hold?{'x-trial-hold':phase}:{}
      if(page){
        await page.setExtraHTTPHeaders(headers)
        const [reply,completed]=await Promise.all([
          page.waitForResponse(r=>r.request().method()==='POST'),
          page.waitForEvent('requestfinished',r=>r.method()==='POST'),
          page.locator(save).first().click()
        ])
        assert.ok(completed===reply.request(),'A different form finished')
        await page.setExtraHTTPHeaders({})
        if(hold){
          assert.ok((await reply.finished())==null)
          remember(reply.headers())
          await page.getByRole('heading',{name:'Could not confirm your submission'}).waitFor()
          await page.getByText('Check the page before submitting again.').waitFor()
          if(js)await page.locator('[aria-busy=true]').waitFor({state:'detached'})
        }else{
          await page.locator(save+'[aria-pressed=true]').first().waitFor()
          await eventually(async()=>{
            assert.deepEqual(await page.evaluate(()=>[...document.fonts].map(f=>f.status)),['loaded','loaded','loaded'])
            return true
          })
        }
        await settled()
        return reply.status()
      }
      posts++
      const reply=await front.send('/',{headers:{...headers,accept:'text/html',cookie},form})
      assert.equal(reply.headers['set-cookie'],undefined)
      if(hold){
        remember(reply.headers)
        assert.match(reply.body,/Could not confirm your submission/)
        assert.match(reply.body,/Check the page before submitting again\./)
      }
      return reply.status
    }
    return {navigate,state,click,session:()=>sessionKey(cookie)}
  }
  try{
    const a=await open('A',engines[0])
    front.route(a)
    const visitor=await visit(),guest=await visit()
    await visitor.navigate('/',0)
    await guest.navigate('/records/blue-hour',0)
    const known=visitor.session(),other=guest.session()
    assert.ok(known!==other&&[known,other].every(key=>/^[0-9a-f]{48}$/.test(key)))
    const b=await open('B',engines[1])
    front.route(a,b)
    assert.deepEqual(await visitor.state(),[])
    assert.deepEqual(await guest.state(),[])
    front.route(b)
    shop=new DatabaseSync(store.shop,{timeout:1500})
    assert.equal(count(shop,'pending_shelves'),2)
    assert.equal(count(shop,'sessions'),0)
    shop.exec(`CREATE TABLE observed(session TEXT, slug TEXT);
      CREATE TRIGGER saved AFTER INSERT ON picks BEGIN
        INSERT INTO observed VALUES(new.session,new.slug);
      END;`)
    gate.exec('BEGIN IMMEDIATE')
    const marker=markers.prepare("SELECT phase FROM reached WHERE operation='first'")
    const click=visitor.click(true)
    click.catch(()=>{})
    const committed=phase==='after'
    let during
    const checkpoint=()=>{
      for(const table of ['observed','picks','first_saves','sessions'])assert.equal(count(shop,table),Number(committed),table)
      assert.equal(count(shop,'pending_shelves'),2-Number(committed))
    }
    try{
      await eventually(()=>marker.get(),5000)
      assert.equal(marker.get().phase,phase)
      checkpoint()
      assert.equal(count(db,'executions'),1)
      assert.equal(front.pending(b),1)
      front.route(a)
      during=await visitor.state()
      assert.deepEqual(during,committed?['blue-hour']:[])
      assert.equal(front.pending(b),1)
      await b.kill()
    }finally{
      if(gate.isTransaction)gate.exec('ROLLBACK')
    }
    assert.equal(await click,502,'First POST should have no upstream acknowledgement')
    assert.equal(posts,1)
    assert.equal(front.stats.forwardedPosts,1)
    checkpoint()
    const saved=await visitor.state()
    const summary={engines,phase,js,hadCookie:!!known,committed:count(shop,'observed'),during:during.length,visible:saved.length}
    console.log('First save after worker loss',JSON.stringify(summary))
    assert.equal(summary.committed,Number(committed))
    assert.deepEqual(saved,committed?['blue-hour']:[],'A visitor must be able to find their own committed first save')
    assert.ok(known&&guest.session()&&known!==guest.session())
    assert.deepEqual(await guest.state(),[])
    const replacement=await open('B',engines[1])
    front.route(replacement)
    assert.deepEqual(await visitor.state(),saved)
    assert.deepEqual(await guest.state(),[])
    front.route(a)
    await visitor.navigate('/saved',Number(committed))
    if(!committed){
      // Only after the writer has died and both replicas have confirmed
      // absence does a person explicitly choose to save a second time.
      await visitor.navigate('/',0)
      assert.equal(await visitor.click(false),js?200:303)
    }
    await visitor.navigate('/saved',1)
    await guest.navigate('/saved',0)
    assert.ok(known===visitor.session()&&other===guest.session(),'Session changed during reconciliation')
    for(const server of [a,replacement]){
      front.route(server)
      assert.deepEqual(await visitor.state(),['blue-hour'])
      assert.deepEqual(await guest.state(),[])
    }
    for(const c of contexts)await c.close()
    assert.deepEqual(failures,[])
    assert.equal(posts,committed?1:2)
    assert.deepEqual(observed.map(x=>x.status),committed?[502]:[502,js?200:303])
    assert.ok(observed.every(x=>x.http===2&&x.path==='/'))
    assert.equal(count(db,'executions'),posts)
    assert.equal(count(shop,'pending_shelves'),1)
    assert.equal(count(shop,'sessions'),1)
    for(const table of ['observed','picks','first_saves']){
      assert.equal(count(shop,table),1)
      const pick=shop.prepare('SELECT session,slug FROM '+table).get()
      assert.ok(pick.session===known&&pick.slug==='blue-hour','Unexpected shelf owner or record')
    }
    const {stats}=front
    assert.equal(http2,stats.requests)
    assert.equal(stats.statuses[404]??0,icons)
    assert.ok(Object.keys(stats.statuses).every(k=>['200','303','304','404','502'].includes(k)))
    assert.equal(stats.posts,posts)
    assert.equal(stats.forwardedPosts,posts)
    assert.equal(stats.wrongEngine,0)
    assert.equal(stats.completed,stats.requests)
    assert.equal(stats.incomplete,0)
    assert.equal(stats.statuses[502],1)
    assert.equal(stats.failed,engines[1]==='standalone'?1:0)
    return {...summary,posts,observed,notice,executions:count(db,'executions'),effects:count(shop,'observed'),
      firstSaves:count(shop,'first_saves'),picks:count(shop,'picks'),blockedScripts,http2,icons,
      readinessRequests:servers.length,replacementMs:replacement.readyMs,proxy:stats}
  }finally{
    await Promise.allSettled(contexts.map(c=>c.close()))
    await front.close()
    try{await Promise.all(servers.map(s=>s.close()))}
    finally{shop?.close();store.close()}
  }
}

export async function firstSaves(lab,tls,browser){
  const rows=[]
  for(const a of ['blood','standalone'])for(const b of ['blood','standalone']){
    for(const js of browser?[true,false]:[null])for(const phase of ['after','before']){
      rows.push(await trial(lab,tls,[a,b],phase,browser,js))
    }
  }
  assert.equal(rows.length,browser?16:8)
  return rows
}
