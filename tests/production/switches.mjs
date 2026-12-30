// Two profiles have the same revision. Changing the authenticated cookie
// in one tab must not redirect an old tab's write to the new account.
import assert from 'node:assert/strict'
import { eventually } from '../support.mjs'
import { cookie, nav, owner, replica, storage } from './lab.mjs'
import { proxy } from './proxy.mjs'

export async function switchAccount(lab,tls,browser,engines,js){
  const store=storage(lab.home)
  const {db}=store
  const servers=[],posts=[],upstreamPosts=[],issues=[]
  let http2=0,clientBlocked=0,context,favicons=0
  const front=await proxy(tls,lab.assets,{observe(req,status,handledBy){
    if(req.httpVersionMajor===2)http2++
    if(req.method==='POST')upstreamPosts.push({path:req.url,status,...handledBy})
    if(status===404&&req.method==='GET'&&req.url==='/favicon.ico')favicons++
  }})
  const {origin}=front
  const account=origin+'/account'
  const counts=()=>['executions','attempts','journal'].map(table=>db.prepare('SELECT count(*) AS n FROM '+table).get().n)
  async function view(page,i,revision){
    if(js)await page.locator('html[data-bless-ready="true"]').waitFor()
    await page.locator('output[data-owner="'+owner(i)+'"]').waitFor()
    assert.equal(await page.locator('output').innerText(),String(revision))
    await eventually(async()=>{
      const fonts=await page.evaluate(()=>[...document.fonts].map(face=>face.status))
      assert.deepEqual(fonts,['loaded','loaded','loaded'])
      return true
    })
  }
  async function open(i,server){
    const page=await context.newPage()
    page.setDefaultTimeout(8500)
    page.on('pageerror',error=>issues.push(error.message))
    page.on('request',request=>{
      if(new URL(request.url()).origin!==origin)issues.push('Unexpected origin')
      if(request.method()==='POST')posts.push(request.url())
    })
    page.on('requestfailed',req=>{
      const reason=req.failure()?.errorText
      if(!js&&reason==='csp'&&req.method()==='GET'&&/^\/_bless\/[^/]+\.js$/.test(new URL(req.url()).pathname))clientBlocked++
      else issues.push('Request failed '+reason)
    })
    const response=await page.goto(account)
    assert.equal(response.status(),200)
    assert.equal(response.headers()['x-trial-replica'],server.instance)
    assert.match(response.headers()['cache-control'],/private, no-store/)
    await view(page,i,0)
    return page
  }
  async function submit(page,label,server,status){
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.url()===account&&r.request().method()==='POST'),
      page.getByRole('button',{name:label,exact:true}).click()
    ])
    assert.equal(response.status(),status,JSON.stringify({engines,js,label,expected:status,
      received:response.status(),counters:counts(),effects:db.prepare('SELECT owner,revision FROM journal').all()}))
    // WebKit exposes only selected headers on a navigation redirect.
    // Always check the actual upstream, replica, path and status at the proxy.
    const replica=response.headers()['x-trial-replica']
    if(status===303){
      assert.equal(new URL(response.headers().location,origin).href,account)
      const next=response.request().redirectedTo()
      assert.equal(next?.url(),account)
      assert.equal(next.method(),'GET')
    }
    if(!replica)assert.ok(status===303&&!js&&browser.browserType().name()==='webkit')
    else assert.equal(replica,server.instance)
    await eventually(()=>upstreamPosts.length===posts.length)
    assert.deepEqual(upstreamPosts.at(-1),{path:'/account',status,instance:server.instance,engine:server.engine})
    if(status===409){
      assert.match(response.headers()['cache-control'],/no-store/)
      assert.doesNotMatch(await response.text(),/private-member-|trial=t\d+|INSERT INTO/)
      await page.getByRole('heading',{name:'Request failed',exact:true}).waitFor()
      assert.equal(await page.locator('[data-owner]').count(),0)
    }
  }
  const signIn=i=>context.addCookies([{name:'trial',value:'t'+i,url:origin,httpOnly:true,secure:true}])
  try{
    for(const [i,name] of ['A','B'].entries())
      servers.push(await replica(lab.builds[name],engines[i],store,origin,{metrics:true}))
    const [a,b]=servers
    context=await browser.newContext({javaScriptEnabled:js,ignoreHTTPSErrors:true})
    front.route(a)
    await signIn(0)
    const stale=await open(0,a)
    const logout=await open(0,a)
    front.route(b)
    await signIn(1)
    const current=await open(1,b)
    // The old form has the very same revision and operation ID that a
    // legitimate first save on B will use. Neither old action should work.
    await submit(stale,'Update account',b,409)
    assert.deepEqual(counts(),[1,0,0])
    front.route(a)
    await submit(logout,'Log out',a,409)
    assert.deepEqual(counts(),[2,0,0])
    const sessions=(await context.cookies()).filter(c=>c.name==='trial')
    assert.equal(sessions.length,1)
    assert.equal(sessions[0].value,'t1')
    front.route(b)
    await submit(current,'Update account',b,js?200:303)
    await view(current,1,1)
    assert.deepEqual(counts(),[3,1,1])
    assert.deepEqual(posts,[account,account,account])
    assert.deepEqual(db.prepare('SELECT owner,operation,revision FROM journal').all().map(row=>({...row})),
      [{owner:owner(1),operation:'revision-0',revision:1}])
    for(const upstream of servers){
      front.route(upstream)
      for(const i of [0,1]){
        const res=await front.send('/account',{headers:{accept:nav,cookie:cookie(i)}})
        assert.equal(res.status,200)
        assert.equal(res.instance,upstream.instance)
        assert.deepEqual(JSON.parse(res.body).data,{owner:owner(i),revision:i})
        for(const token of res.body.matchAll(/private-member-\d+/g))assert.equal(token[0],owner(i))
      }
    }
    const p=front.stats
    assert.deepEqual([p.posts,p.forwardedPosts,p.failed,p.incomplete,p.wrongEngine],[3,3,0,0,0])
    assert.equal(http2,p.requests)
    assert.equal(p.completed,p.requests)
    assert.deepEqual(p.engines,p.routed)
    assert.equal(p.statuses[409],2)
    assert.equal(p.statuses[303]??0,js?0:1)
    assert.equal(p.statuses[404]??0,favicons)
    assert.deepEqual(Object.keys(p.statuses).filter(code=>!['200','303','304','404','409'].includes(code)),[])
    assert.deepEqual(issues,[])
    return {engines,js,clientBlocked,http2,favicons,readinessRequests:2,submissions:posts.length,
      counters:counts(),revisions:[0,1],upstreamPosts,proxy:p}
  }finally{
    try{await context?.close()}finally{
      await front.close()
      try{await Promise.all(servers.map(server=>server.close()))}finally{store.close()}
    }
  }
}
