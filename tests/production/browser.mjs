import assert from 'node:assert/strict'
import { observeStore } from './store.mjs'
import { verifyAccountUpdates } from './audit.mjs'
import { testBrowser } from '../release-browser.mjs'
import { eventually, watchErrors } from '../support.mjs'
import { cookie, nav, owner, replica, storage } from './lab.mjs'
import { proxy } from './proxy.mjs'
import { savedAssets, verifyPreloads } from './preloads.mjs'
import { firstSaves } from './first-save.mjs'
import { switchAccount } from './switches.mjs'
import { sharedTabs } from './tabs.mjs'

const button='button[data-save="blue-hour"]'
export const pairs=[['blood','blood'],['standalone','standalone'],['blood','standalone'],['standalone','blood']]

function hold({gate,markers}){
  const phase=markers.prepare("SELECT phase FROM reached WHERE operation='first'")
  gate.exec('BEGIN IMMEDIATE')
  return {wait:()=>eventually(()=>phase.get()?.phase==='after'),release:()=>gate.exec('ROLLBACK')}
}

export async function exercise(lab,tls,browser,engines,js,onStep=async()=>{},deployment,onLostReply){
  const statuses={},protocols={},iconRequests=[]
  const servers=[],contexts=[],errors=[],writes=[],aborted=[]
  let blockedScripts=0,rollingBack
  const predicted=new Map()
  const accountReplies=[],accountUpdates=[]
  const front=await proxy(tls,lab.assets,{capacity:deployment?.connections,slowFonts:!js,observe(req,status,handledBy){
    if(req.method==='POST'&&req.url==='/account')accountReplies.push({status,...handledBy})
    const key='http'+req.httpVersionMajor
    protocols[key]=(protocols[key]??0)+1
    if(status>=200&&status<400)return
    if(!status)console.error('Incomplete response on',engines,js?'interactive':'no JS',
      req.method,req.url.split('?')[0],'from',req.headers.referer?new URL(req.headers.referer).pathname:'unknown',
      'after',writes.length,'browser submissions')
    const label=[req.method,req.url.split('?')[0],status||'incomplete'].join(' ')
    if(req.url==='/favicon.ico')iconRequests.push({method:req.method,status,posts:front.stats.forwardedPosts})
    statuses[label]=(statuses[label]??0)+1
  }})
  const store=deployment?.store??storage(lab.home)
  const inspect=deployment?.inspect??(key=>observeStore(store,key))
  const {origin:url}=front
  const step=(page,message)=>onStep(page,message,{
    posts:front.stats.posts,forwarded:front.stats.forwardedPosts,
    a:front.stats.engines['A-'+engines[0]]??0,b:front.stats.engines['B-'+engines[1]]??0
  })
  async function tab(existing){
    // Only this disposable browser context accepts the ephemeral certificate.
    // The independent HTTP/2 client validates the certificate and hostname.
    const context=existing??await browser.newContext({javaScriptEnabled:js,ignoreHTTPSErrors:true})
    if(!existing)contexts.push(context)
    const page=await context.newPage()
    page.on('request',req=>{
      if(rollingBack!==page)return
      const address=new URL(req.url())
      predicted.set(req,{method:req.method(),path:address.pathname+address.search,
        type:req.resourceType(),page:new URL(page.url()).pathname,start:performance.now()})
    })
    page.on('requestfinished',req=>{
      const row=predicted.get(req)
      if(row)row.finished=performance.now()
    })
    page.on('requestfailed',req=>{
      const path=new URL(req.url()).pathname
      const reason=req.failure()?.errorText
      // Chromium reports blocked scripts even though they never reach
      // the HTTP/2 server when page execution is disabled.
      if(!js&&reason==='csp'&&req.method()==='GET'&&path.startsWith('/_bless/')&&path.endsWith('.js')){
        blockedScripts++
        return
      }
      const row=predicted.get(req)
      if(row&&reason&&js&&writes.length===3){
        row.failed=reason
        row.stop=performance.now()
      }else aborted.push({method:req.method(),path,reason,submissions:writes.length})
    })
    const issues=watchErrors(page)
    const expectedProblems=[]
    errors.push({issues,expectedProblems})
    // Intercepting every asset disables the browser's ordinary HTTP cache.
    // Observe the actual network and check that all traffic stayed local.
    page.on('request',req=>{
      if(new URL(req.url()).origin!==url)issues.push('Non-local resource')
    })
    page.on('response',res=>{
      const row=predicted.get(res.request())
      if(row){
        row.status=res.status()
        row.response=performance.now()
        row.replica=res.headers()['x-trial-replica']
        if(row.type==='script')row.bytes=Number(res.headers()['content-length'])
      }
      if(res.url().includes('/_bless/') && res.status()>=400)issues.push('Asset status '+res.status())
      if(res.status()>=400)expectedProblems.push([res.status(),new URL(res.url()).pathname])
    })
    page.setDefaultTimeout(9000)
    page.on('request',req=>{if(req.method()==='POST')writes.push(new URL(req.url()).pathname)})
    return page
  }
  async function start(name,engine){
    const server=await (deployment?.replica??replica)(lab.builds[name],engine,store,url,{workers:2})
    servers.push(server)
    return server
  }
  const ready=async page=>{
    if(js)await page.locator('html[data-bless-ready="true"]').waitFor()
    // WebKit can finish the document before font-display:swap transfers
    // settle. Let each inspected page finish before the controller replaces
    // it. Page scripts stay disabled in the no-JS browser context.
    // Poll from the controller. Firefox suspends promises created inside
    // a page whose script execution is disabled.
    await eventually(async()=>{
      const fonts=await page.evaluate(()=>[...document.fonts].map(face=>[face.family,face.status]))
      assert.equal(fonts.length,3,'Missing shop fonts at '+new URL(page.url()).pathname)
      for(const [family,status] of fonts)assert.equal(status,'loaded',family)
      return true
    },8500)
  }
  // The live performance pair uses identical page titles. Read the actual
  // boot data so an old render cannot pass just by matching the heading.
  async function checkLiveBuild(page,version){
    if(!lab.report.live)return
    const boot=JSON.parse(await page.locator('script#__bless').textContent())
    const engine=engines[version==='A'?0:1]
    const expected=lab.report.builds[version]
    assert.equal(boot.build,engine==='standalone'?expected.embeddedId:expected.id)
  }
  async function grid(page,version,saved){
    await page.getByRole('heading',{name:lab.builds[version].title,exact:true}).waitFor()
    await ready(page)
    await checkLiveBuild(page,version)
    await page.locator(button+'[aria-pressed="'+saved+'"]').waitFor()
    assert.equal(await page.locator('.counter').innerText(),saved?'1':'0')
  }
  async function saved(cookie,expected){
    const res=await front.send('/saved',{headers:{accept:nav,...cookie?{cookie}:{}}})
    assert.equal(res.status,200)
    assert.equal(res.headers['cache-control'],'private, no-store')
    assert.doesNotMatch(res.body,/runout=|INSERT INTO picks/i)
    assert.deepEqual(JSON.parse(res.body).data.initial,expected)
  }
  async function shelfKey(page){
    const all=await page.context().cookies(url)
    const keys=all.filter(c=>c.name==='runout')
    assert.equal(keys.length,1)
    const [key]=keys
    assert.ok(key.httpOnly&&key.secure&&key.sameSite==='Lax'&&/^[0-9a-f]{48}$/.test(key.value))
    const slots=all.filter(c=>/^runout_tab_[a-f0-9]{24}$/.test(c.name))
    assert.equal(slots.length,1)
    assert.ok(slots[0].httpOnly&&slots[0].secure&&slots[0].sameSite==='Lax'&&slots[0].value===key.value)
    return key.value
  }
  try{
    const a=await start('A',engines[0])
    front.route(a)
    const page=await tab(), guest=await tab()
    await page.goto(url)
    await grid(page,'A',false)
    await guest.goto(url+'/records/blue-hour')
    await ready(guest)
    await guest.locator('article '+button+'[aria-pressed=false]').waitFor()
    const first=await shelfKey(page),otherKey=await shelfKey(guest)
    assert.ok(first!==otherKey)
    await step(page,'Two visitors have the original shop open. The first tab is still on A.')
    let b=await start('B',engines[1])
    front.route(a,b)
    const reads=await Promise.all([0,1].map(i=>front.send('/health',{headers:{cookie:cookie(i)}})))
    for(const [i,res] of reads.entries()){
      assert.equal(res.instance,[a,b][i].instance)
      assert.deepEqual(JSON.parse(res.body),{instance:res.instance,member:{owner:owner(i),revision:0}})
    }
    front.route(b)
    await step(page,'Both replicas answered. Traffic now goes to B. Save Blue Hour from the old tab and stop the writer before the browser receives its reply.')
    const writer=b
    const reconcile=async()=>{
      assert.equal(front.stats.posts,1)
      assert.equal(front.stats.forwardedPosts,1)
      const token='runout='+first
      await saved(token,['blue-hour'])
      await saved('',[])
      b=await start('B',engines[1])
      front.route(b)
      await saved(token,['blue-hour'])
    }
    if(onLostReply){
      // The marker in the app is after SQLite COMMIT and before the
      // action returns. Acknowledgement cannot have reached the proxy.
      assert.equal(writer.engine,'standalone')
      await page.setExtraHTTPHeaders({'x-trial-hold':'after'})
      const barrier=deployment?await deployment.hold():hold(store)
      const click=Promise.all([
        page.waitForResponse(r=>r.request().method()==='POST'),
        page.waitForEvent('requestfinished',r=>r.method()==='POST'),
        page.locator(button).click()
      ])
      click.catch(()=>{})
      try{
        await barrier.wait()
        assert.equal(front.pending(writer),1)
        front.route(a)
        await writer.kill()
      }finally{await barrier.release()}
      const [lost,completed]=await click
      assert.ok(completed===lost.request(),'A different form finished')
      await page.setExtraHTTPHeaders({})
      assert.equal(lost.status(),502)
      assert.equal(lost.headers()['x-trial-replica'],writer.instance)
      assert.ok((await lost.finished())==null)
      assert.equal(lost.headers()['x-bless-engine'],undefined)
      await page.getByRole('heading',{name:'Could not confirm your submission'}).waitFor()
      await page.getByText('Check the page before submitting again.').waitFor()
      assert.equal(front.stats.failed,1)
      if(!js)assert.equal(await page.locator('link[rel="icon"]').getAttribute('href',{timeout:1000}),'data:,')
      assert.deepEqual(writes,['/'])
      await reconcile()
      await onLostReply()
      // A fresh GET lets the visitor check the result without resubmitting.
      const recovered=await page.goto(url)
      assert.equal(recovered.status(),200)
      assert.equal(recovered.headers()['x-trial-replica'],b.instance)
    }else{
      const ack=front.beforeFormAck(async (upstream,headers,status)=>{
        assert.equal(upstream,writer)
        assert.equal(status,js?200:303)
        assert.equal(headers['set-cookie'],undefined)
        front.route(a)
        await writer.kill()
        await reconcile()
      })
      await Promise.all([page.locator(button).click(),ack])
    }
    await writer.close()
    await a.close()
    await grid(page,'B',true)
    assert.deepEqual(writes,['/'])
    assert.ok(await shelfKey(page)===first)
    const signed='runout='+first
    await saved(signed,['blue-hour'])
    await step(page,'Blue Hour survived. The old replica and the replacement both confirmed it. The browser sent exactly one POST.')
    await guest.reload()
    await ready(guest)
    await guest.locator('article '+button+'[aria-pressed=false]').waitFor()
    assert.equal(await guest.locator('.counter').innerText(),'0')
    assert.ok(await shelfKey(guest)===otherKey)
    const other=await front.send('/saved',{headers:{accept:'text/html'}})
    assert.equal(other.status,200)
    assert.ok(other.body.includes('saved-empty')&&!other.body.includes(first)&&!other.body.includes(otherKey))
    await saved('',[])
    // Give the other visitor their own committed change. A blank guest
    // page alone would miss a server that always returned an empty shelf.
    await guest.goto(url+'/records/after-rain')
    await ready(guest)
    const second='button[data-save="after-rain"]'
    await guest.locator('article '+second+'[aria-pressed=false]').click()
    await guest.locator('article '+second+'[aria-pressed=true]').waitFor()
    await ready(guest)
    assert.ok(await shelfKey(guest)===otherKey)
    const secondCookie='runout='+otherKey
    await saved(secondCookie,['after-rain'])
    await saved(signed,['blue-hour'])
    await step(guest,'The second visitor saved After Rain. Each visitor sees only their own pick. Now roll back to A.')
    // Invalid saves cannot contaminate the other session or cross versions.
    const invalid=await front.send('/records/blue-hour',{form:{slug:'after-rain',intent:'save'},headers:{cookie:signed}})
    assert.equal(invalid.status,422)
    assert.match(invalid.body,/role="alert"/)
    const again=await start('A',engines[0])
    front.route(again)
    await b.close()
    await saved(signed,['blue-hour'])
    await page.locator('.saved-link').click()
    await page.waitForURL(url+'/saved')
    await page.getByRole('heading',{name:'Saved picks',exact:true}).waitFor()
    await ready(page)
    await page.locator('.shelf '+button+'[aria-pressed=true]').waitFor()
    assert.equal(await page.locator('.shelf '+second).count(),0)
    await step(page,'A still shows Blue Hour after rollback. Remove it, go Back and verify the other shelf.')
    await page.locator(button).click()
    await page.locator('.saved-empty').waitFor()
    await ready(page)
    await saved(signed,[])
    await page.goBack()
    if(!js && new URL(page.url()).pathname==='/saved'){
      await ready(page)
      await page.goBack()
    }
    await page.waitForURL(url+'/')
    // The URL changes before popstate finishes rendering. Wait for a
    // real shop grid rather than interrupting its downloads with reload.
    const originalTitle=lab.report.live?'New arrivals Live':'New arrivals A'
    await page.getByRole('heading',{name:originalTitle,exact:true}).waitFor()
    await ready(page)
    await page.locator('[aria-busy=true]').waitFor({state:'detached'})
    const history={title:await page.locator('h1').innerText(),count:await page.locator('.counter').innerText(),
      saved:await page.locator('[data-save][aria-pressed=true]').evaluateAll(nodes=>nodes.map(n=>n.dataset.save))}
    assert.deepEqual(history,{title:originalTitle,count:'0',saved:[]})
    await checkLiveBuild(page,'A')
    // Browser history can still hold a previous saved state. Check a fresh read.
    await page.reload()
    await grid(page,'A',false)
    if(js)rollingBack=guest
    await guest.locator('.saved-link').click()
    await guest.locator('.shelf '+second+'[aria-pressed=true]').waitFor()
    assert.equal(await guest.locator('.shelf '+button).count(),0)
    await guest.waitForURL(url+'/saved')
    await ready(guest)
    await saved(secondCookie,['after-rain'])
    rollingBack=undefined
    await step(guest,'After Rain is still saved. Verify duplicate submissions, stale revisions, validation, logout and expiry.')
    assert.deepEqual(writes,['/','/records/after-rain','/saved'])
    assert.equal(front.stats.posts,4)
    assert.equal(front.stats.forwardedPosts,4)
    const shelf=inspect('shelf')
    assert.equal(shelf.count,2)
    assert.equal(shelf.integrity,'ok')
    assert.ok(JSON.stringify(shelf.picks)===JSON.stringify([[otherKey,'after-rain']]))
    assert.ok(JSON.stringify(shelf.first)===JSON.stringify([[first,'blue-hour'],[otherKey,'after-rain']]))
    // Both the browser and the other replica must forget a signed-out identity.
    await page.context().addCookies([{url,name:'trial',value:'t0',secure:true,httpOnly:true}])
    await page.goto(url+'/account')
    await ready(page)
    await page.locator('output[data-owner="'+owner(0)+'"]').waitFor()
    const duplicate=await tab(page.context()), stale=await tab(page.context())
    for(const copy of [duplicate,stale]){
      await copy.goto(url+'/account')
      await ready(copy)
      assert.equal(await copy.locator('output').innerText(),'0')
    }
    // The last opened tab is now in front. Activate each older tab before
    // clicking. A missing click, an upstream failure and a stale view can
    // all present as a timeout waiting for the revision to change.
    async function submit(target,label,confirm){
      const i=accountUpdates.length
      const progress=()=>({browserPosts:writes.length,accepted:front.stats.posts,
        forwarded:front.stats.forwardedPosts,reply:accountReplies[i],
        ...inspect('final'),attempts:inspect('attempts')})
      let stage='activate'
      try{
        await target.bringToFront()
        stage='submit'
        await Promise.all([
          target.waitForRequest(r=>r.method()==='POST'&&r.url()===url+'/account'),
          target.getByRole('button',{name:label,exact:true}).click()
        ])
        stage='reply'
        await eventually(()=>accountReplies.length===i+1)
        const row=progress()
        stage='view'
        await confirm()
        accountUpdates.push(row)
      }catch(error){
        console.error('Account update failed',JSON.stringify({engines,js,i,stage,...progress()}))
        throw error
      }
    }
    for(const target of [page,duplicate]){
      await submit(target,'Update account',async()=>{
        await target.getByText('1',{exact:true}).and(target.locator('output')).waitFor()
        await ready(target)
        assert.equal(await target.locator('input[name=revision]').inputValue(),'1')
      })
    }
    for(const [label,message] of [['Save alternate','Stale revision'],['Check validation','Invalid operation']]){
      await submit(stale,label,async()=>{
        await stale.getByText(message,{exact:true}).waitFor()
        await ready(stale)
        assert.equal(await stale.locator('output').innerText(),'1')
      })
    }
    assert.deepEqual(inspect('attempts'),[2,1,1])
    await submit(page,'Log out',async()=>{
      await page.waitForURL(url+'/')
      await grid(page,'A',false)
    })
    verifyAccountUpdates(accountUpdates,engines[0],js)
    assert.ok(!(await page.context().cookies()).some(c=>c.name==='trial'))
    await guest.context().addCookies([{url,name:'trial',value:'t1',secure:true,httpOnly:true}])
    await guest.goto(url+'/account')
    await ready(guest)
    await guest.locator('output[data-owner="'+owner(1)+'"]').waitFor()
    assert.equal(inspect('expire'),1)
    const restarted=await start('B',engines[1])
    front.route(restarted)
    const expired=await guest.reload()
    assert.equal(expired.status(),401)
    assert.doesNotMatch(await guest.content(),/private-member-/)
    assert.equal((await front.send('/account',{headers:{cookie:cookie(0)}})).status,401)
    await saved(signed,[])
    await saved(secondCookie,['after-rain'])
    assert.deepEqual(writes,['/','/records/after-rain','/saved',...Array(5).fill('/account')])
    assert.equal(front.stats.posts,9)
    assert.equal(front.stats.forwardedPosts,9)
    assert.equal(front.stats.wrongEngine,0)
    assert.equal(front.stats.failed,onLostReply?1:0)
    const {executions,commits}=inspect('final')
    assert.equal(executions,9)
    assert.equal(commits,1)
    assert.deepEqual(errors.map(row=>row.expectedProblems),[onLostReply?[[502,'/']]:[],[[401,'/account']],[],[[422,'/account'],[422,'/account']]])
    for(const {issues,expectedProblems} of errors){
      const remaining=expectedProblems.map(([status])=>status)
      for(const message of issues){
        const status=Number(message.match(/^Failed to load resource: the server responded with a status of (401|422|502)\b/)?.[1])
        const pos=remaining.indexOf(status)
        assert.ok(pos!==-1,message)
        remaining.splice(pos,1)
      }
    }
    // Browser-level observers omit automatic icon requests for the
    // unstyled 401 document. Count those separately from missing assets.
    const expected={'POST /records/blue-hour 422':1,'POST /account 422':2,'GET /account 401':2}
    if(onLostReply)expected['POST / 502']=1
    assert.deepEqual(iconRequests,statuses['GET /favicon.ico 404']?[{method:'GET',status:404,posts:9}]:[],
      'Only the final expired session can request the fallback icon')
    if(statuses['GET /favicon.ico 404'])expected['GET /favicon.ico 404']=1
    assert.deepEqual(statuses,expected)
    assert.deepEqual(aborted,[])
    const cancelledPreloads=verifyPreloads([...predicted.values()],savedAssets(lab.report.builds),again.instance)
    if(cancelledPreloads.length)console.log('Reconciled cancelled prediction on rollback',
      cancelledPreloads.map(({path,overlap,replacementMs})=>({path,overlap,replacementMs})))
    assert.deepEqual(protocols,{http2:front.stats.requests})
    if(!js)assert.ok(front.stats.slowFonts>0,'Expected delayed font transfers')
    assert.equal(front.stats.incomplete,0)
    assert.equal(front.stats.completed,front.stats.requests)
    return {engines,js,writes,statuses,iconRequests,protocols,accountUpdates,readinessRequests:servers.length,writerLostBeforeBrowserAck:true,
      lostBeforeHeaders:Boolean(onLostReply),shopSessions:shelf.count,preparedSessions:2,firstSaves:shelf.first.length,committedRevisions:1,
      expectedErrors:errors.flatMap(row=>row.expectedProblems),blockedScripts,aborted,cancelledPreloads,history,executions,proxy:front.stats}
  } finally {
    try{
      try{await Promise.all(contexts.map(c=>c.close()))}
      finally{await front.close()}
    }finally{
      try{await Promise.all(servers.map(s=>s.close()))}
      finally{store.close()}
    }
  }
}

export async function browsers(lab,tls){
  const browser=await testBrowser()
  const cases=[],switches=[]
  try {
    for(const engines of pairs)for(const js of [true,false]){
      console.log('Testing old tabs',engines.join(' → '),js?'interactive':'no JavaScript')
      cases.push(await exercise(lab,tls,browser,engines,js))
    }
    for(const engines of pairs)for(const js of [true,false]){
      console.log('Testing account changes',engines.join(' → '),js?'interactive':'no JavaScript')
      switches.push(await switchAccount(lab,tls,browser,engines,js))
    }
    const first=await firstSaves(lab,tls,browser)
    const tabs=await sharedTabs(lab,tls,browser,pairs)
    return {browser:process.env.VESSEL_TEST_BROWSER??'chrome',version:browser.version(),cases,switches,first,tabs}
  } finally { await browser.close() }
}
