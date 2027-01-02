import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { eventually, watchErrors } from '../../support.mjs'
import { certificate, proxy } from '../proxy.mjs'

const queries=[
  ['Trail','gear'], ['River','shoes'], ['Alpine','clothes'],
  ['Pack','extras'], ['Missing','gear'], ['Trail','clothes']
]
const users=[['violet','Violet Finch'],['fern','Fern Pine'],['none','Sign in'],['','Sign in']]
const tags=html=>html.replaceAll('<!-- -->','')
const names=['Violet Finch','Fern Pine','Revised Finch']
const cartQty=db=>db.prepare('SELECT quantity FROM cart WHERE id = 1').get().quantity

async function read(server,path,sid='') {
  const r=await server.get(path,{redirect:'manual',headers:sid?{cookie:'sid='+sid}:{}})
  const html=tags(await r.text())
  assert.equal(r.status,200,path)
  assert.equal(r.headers.get('x-bless-engine'),server.engine)
  assert.match(html,/Vessel Outfitters/)
  assert.match(html,/<\/html>\s*$/)
  assert.equal((html.match(/id="counter"/g)??[]).length,server.plain?0:1)
  return html
}

async function rows(server,path,expected) {
  const html=await read(server,path)
  const actual=[...html.matchAll(/<li data-item="(\d+)">\s*<strong>([^<]+)<\/strong><span>([^<]+)<\/span><b>\$(\d+\.\d+)<\/b>/g)]
  assert.equal((html.match(/<li\b/g)??[]).length,expected.length,path)
  assert.deepEqual(actual.map(m=>m.slice(1)),
    expected.map(r=>[String(r.id),r.name,r.category,(r.cents/100).toFixed(2)]),path)
}

async function account(server,sid,username) {
  const html=await read(server,'/account',sid)
  assert(html.includes('<p id="user">'+username+'</p>'))
  for(const other of names)if(username!==other)assert(!html.includes(other))
}

export async function verifyStore(server,path) {
  const db=new DatabaseSync(path)
  try {
    const all=db.prepare('SELECT * FROM items ORDER BY id').all()
    assert.equal(all.length,2000)
    const catalog=()=>rows(server,'/catalog/1',db.prepare('SELECT * FROM items WHERE id <= 20 ORDER BY id').all())
    for(let page=1;page<=100;page++)await rows(server,'/catalog/'+page,all.slice((page-1)*20,page*20))
    const search=([term,category])=>rows(server,'/search?q='+term+'&category='+category,
      db.prepare('SELECT * FROM items WHERE category=? AND instr(name,?)>0 ORDER BY id LIMIT 20').all(category,term))
    for(const pair of queries)await search(pair)
    for(const pair of users)await account(server,...pair)
    const update=db.prepare('UPDATE items SET name=? WHERE id=1')
    const change=db.prepare('UPDATE sessions SET username=? WHERE sid=?')
    try {
      update.run('Trail Revised 1')
      change.run('Revised Finch','violet')
      await catalog()
      await search(queries[0])
      await account(server,'violet','Revised Finch')
      await account(server,...users[1])
    }finally{
      update.run(all[0].name)
      change.run('Violet Finch','violet')
    }
    await catalog()
    await search(queries[0])
    await account(server,...users[0])
    const cart=await read(server,'/cart')
    assert(cart.includes('<p id="amount">'+cartQty(db)+'</p>'))
    assert.match(cart,/<form[^>]+method="post"/i)
    return {catalog:100,queries:queries.length,users:users.length,changedAndRestored:true}
  }finally{db.close()}
}

// Check exact script paths in a cold context. Measure the response bodies
// with gzip accepted separately so browser protocol overhead stays separate.
export async function delivery(server,driver) {
  const paths={'/catalog/[page]':'/catalog/1','/search':'/search?q=Trail&category=gear',
    '/account':'/account','/cart':'/cart'}
  const reports={}
  for(const [pattern,url] of Object.entries(paths)){
    const expected=server.routes[pattern]
    const doc=await server.get(url,{headers:{'Accept-Encoding':'identity'}})
    assert.equal(doc.status,200)
    assert.equal(doc.headers.get('x-bless-engine'),server.engine)
    const html=await doc.text()
    const serialized=html.match(/<script[^>]*type="application\/json"[^>]*>(.*?)<\/script>/s)?.[1]
    if(server.plain){
      assert.equal(expected.mode,'html')
      assert.doesNotMatch(html,/<script\b|\bmodulepreload\b/i)
      assert.deepEqual(expected.paths,[])
    }else{
      assert(serialized)
      const state=JSON.parse(serialized)
      if(expected.mode==='islands')assert.deepEqual(state,{islands:[[]]})
      else assert(state.data)
      assert.equal((html.match(/<script\b/gi)??[]).length,2)
    }
    let js=0
    for(const path of expected.paths){
      const response=await server.get(path,{headers:{'Accept-Encoding':'gzip'}})
      assert.equal(response.status,200)
      const size=Number(response.headers.get('content-length'))
      assert(size>0)
      js+=size
      const script=await response.text()
      assert.doesNotMatch(script,/FROM items|FROM sessions|Violet Finch|Fern Pine|STORE_DB/)
    }
    assert.equal(js,expected.js)
    const result=reports[pattern]={js,html:Buffer.byteLength(html),inline:Buffer.byteLength(serialized??'')}
    if(!driver)continue
    const context=await driver.newContext()
    const seen=[]
    try {
      const page=await context.newPage()
      const errors=watchErrors(page)
      page.setDefaultTimeout(8000)
      page.on('request',r=>{
        if(r.resourceType()!=='script')return
        const target=new URL(r.url())
        seen.push(target.origin===server.url?target.pathname:'external')
      })
      await page.goto(server.url+url)
      if(server.plain){
        assert.equal(await page.locator('script, #counter').count(),0)
      }else{
        await page.locator('html[data-bless-ready="true"]').waitFor()
        await page.locator('#counter').click()
        assert.equal(await page.locator('#counter').textContent(),'Cart 1')
      }
      assert.deepEqual(seen.sort(),[...expected.paths].sort())
      assert.deepEqual(errors,[])
      result.clicked=!server.plain
      result.scripts=seen.length
    }finally{await context.close()}
  }
  return reports
}

// WebKit omits most headers on native redirects. Observe those POSTs at
// the same local TLS proxy as the rollout tests. Keep performance samples
// and the script checks on direct connections to the packed servers.
export async function browserChecks(lab,driver) {
  const replies=[],apps={}
  const front=driver.browserType().name()==='webkit'
    ? await proxy(certificate(lab.home),new Map(),{observe(req,status,upstream){
        if(req.method==='POST')replies.push({url:req.url,status,...upstream})
      }}) : undefined
  try{
    for(const [name,build] of Object.entries(lab.builds)){
      const server=await build.start(lab.path,front?.origin)
      try{
        front?.route({...server,instance:name})
        const check=await verifyStore(server,lab.path)
        const transfer=await delivery(server,driver)
        const forms=await browserForms(server,lab.path,driver,front?.origin)
        assert.equal(forms.length,6)
        if(front){
          await eventually(()=>replies.length>=forms.length)
          assert.deepEqual(replies.splice(0),forms.map(({status})=>({
            url:'/cart',status,instance:name,engine:server.engine
          })))
        }
        apps[name]={build:build.report,check,transfer,forms}
        console.log('Verified',name,JSON.stringify(transfer['/catalog/[page]']))
      }finally{await server.stop()}
    }
    if(front){
      const total=6*Object.keys(apps).length
      assert.equal(front.stats.posts,total)
      assert.equal(front.stats.forwardedPosts,total)
      assert.equal(replies.length,0)
    }
    return apps
  }finally{await front?.close()}
}

async function browserForms(server,path,driver,origin) {
  const cart=(origin??server.url)+'/cart'
  const db=new DatabaseSync(path)
  const submissions=[]
  try {
    db.prepare('UPDATE cart SET quantity=1 WHERE id=1').run()
    for(const javaScriptEnabled of [false,true]){
      const context=await driver.newContext({javaScriptEnabled,ignoreHTTPSErrors:!!origin})
      try {
        const page=await context.newPage(),posts=[],errors=[]
        page.setDefaultTimeout(8000)
        page.on('pageerror',e=>errors.push(e.message))
        page.on('request',r=>{
          if(r.method()==='POST')posts.push(new URL(r.url()).pathname)
          if(server.plain&&r.resourceType()==='script')errors.push('Unexpected script in native form')
        })
        await page.goto(cart)
        const n=javaScriptEnabled?'3':'7'
        for(const value of [n,'0','abc']){
          if(javaScriptEnabled&&!server.plain)await page.locator('html[data-bless-ready="true"]').waitFor()
          await page.getByLabel('Quantity').fill(value)
          const [post]=await Promise.all([
            page.waitForResponse(r=>r.request().method()==='POST'),
            page.getByRole('button',{name:'Update'}).click()
          ])
          assert.equal(post.url(),cart)
          const valid=value===n
          const enhanced=javaScriptEnabled&&server.routes['/cart'].mode==='full'
          assert.equal(post.status(),valid?(enhanced?200:303):422)
          const engine=post.headers()['x-bless-engine']
          if(engine===undefined)assert.ok(origin && post.status()===303)
          else assert.equal(engine,server.engine)
          if(!valid)await page.getByText('Enter one digit from 1 to 9').waitFor()
          await page.locator('#amount',{hasText:n}).waitFor()
          assert.equal(cartQty(db),Number(n))
          if(post.status()===303){
            assert.equal(new URL(post.headers().location,cart).href,cart)
            const next=post.request().redirectedTo()
            assert.equal(next?.method(),'GET')
            assert.equal(next.url(),cart)
            const response=await next.response()
            assert.equal(response?.status(),200)
            assert.equal(response.headers()['x-bless-engine'],server.engine)
          }
          if(server.plain)assert.equal(await page.locator('script').count(),0)
          // Reloading a native 422 document resubmits its POST. Revisit
          // through GET and require only one POST per user action.
          if(valid)await page.reload()
          else await page.goto(cart)
          assert.equal(await page.locator('#amount').textContent(),n)
          assert.equal(await page.getByRole('alert').count(),0)
          assert.equal(cartQty(db),Number(n))
          submissions.push({javaScriptEnabled,value,status:post.status(),stored:n})
        }
        assert.deepEqual(posts,['/cart','/cart','/cart'])
        assert.deepEqual(errors,[])
      }finally{await context.close()}
    }
    return submissions
  }finally {db.close()}
}
