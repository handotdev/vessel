// The record store is the same application used for the release workload.
// Exercise its real SQLite/session code with native and hydrated submissions.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { cli, command, json, root, serve, text, watchErrors } from './support.mjs'
import { testBrowser } from './release-browser.mjs'
import { testSDK } from './test-sdk.mjs'
import { createShop } from '../examples/shop-actions/create.mjs'
import { launch } from '../standalone/tests/service.mjs'

const packed = process.argv.includes('--packed')
const detail='/records/blue-hour'
const button='[data-save="blue-hour"]'
const saved=button+'[aria-pressed=true]'
const tag = 'runout='
const file = join(root,'.work')
mkdirSync(file,{recursive:true})
const home = mkdtempSync(join(file,'shop-actions-'))
const accept=packed?'application/vnd.vessel+json':'application/vnd.bless+json'

async function contract(server,reserve) {
  function post(path,slug,intent,cookie='',origin=server.url) {
    return server.get(path,{method:'POST',body:new URLSearchParams({slug,intent}),
      headers:{origin,...cookie?{cookie}:{}},redirect:'manual'})
  }
  async function picks(cookie) {
    const response = await server.get('/saved',{headers:{accept,...cookie?{cookie}:{}}})
    assert.equal(response.status,200)
    assert.equal(response.headers.get('cache-control'),'private, no-store')
    const body = await response.json()
    assert(!JSON.stringify(body).includes(tag))
    return body.data.initial
  }
  async function prepare(cookie='') {
    const response=await server.get(detail,{headers:{cookie,accept}})
    assert.equal(response.status,200)
    assert.equal(response.headers.get('cache-control'),'private, no-store')
    const fresh=response.headers.get('set-cookie').split(';')[0]
    assert.match(fresh,/^runout=[0-9a-f]{48}$/)
    assert.notEqual(fresh,cookie)
    assert.deepEqual((await response.json()).data.initial,[])
    return fresh
  }
  if(reserve)assert.equal((await post(detail,'blue-hour','save')).status,401)
  const issued=reserve?await prepare():''
  const added=await post(detail,'blue-hour','save',issued)
  assert.equal(added.status,303)
  assert.equal(added.headers.get('location'),detail)
  assert.equal(added.headers.has('set-cookie'),!reserve)
  const cookie=issued||added.headers.get('set-cookie').split(';')[0]
  assert.match(cookie,/^runout=[0-9a-f]{48}$/)
  assert.deepEqual(await picks(cookie),['blue-hour'])
  assert.deepEqual(await picks(''),[])
  assert.equal((await post(detail,'blue-hour','remove',cookie,'https://another.example')).status,403)
  for (const [path,slug,intent] of [[detail,'after-rain','save'],['/','blue-hour','toggle'],['/saved','missing','remove']]) {
    const response=await post(path,slug,intent,cookie)
    assert.equal(response.status,422)
    assert.match(await response.text(),/role="alert"/)
  }
  assert.equal((await post('/','blue-hour','save',cookie)).status,303)
  assert.deepEqual(await picks(cookie),['blue-hour'])
  const fake=tag+'a'.repeat(48)
  if(reserve)assert.equal((await post('/','after-rain','save',fake)).status,409)
  const pending=reserve?await prepare(fake):''
  const changed=await post('/','after-rain','save',pending||fake)
  assert.equal(changed.status,303)
  assert.equal(changed.headers.has('set-cookie'),!reserve)
  const other=pending||changed.headers.get('set-cookie').split(';')[0]
  assert.notEqual(other,fake)
  assert.deepEqual(await picks(fake),[])
  assert.deepEqual(await picks(other),['after-rain'])
  // Keep the original newest-first order after a duplicate save.
  // The same record can belong to both people.
  assert.equal((await post('/','after-rain','save',cookie)).status,303)
  assert.deepEqual(await picks(cookie),['after-rain','blue-hour'])
  assert.equal((await post('/','blue-hour','save',cookie)).status,303)
  assert.deepEqual(await picks(cookie),['after-rain','blue-hour'])
  assert.equal((await post('/saved','after-rain','remove',cookie)).status,303)
  assert.deepEqual(await picks(cookie),['blue-hour'])
  assert.deepEqual(await picks(other),['after-rain'])
  assert.equal((await post('/saved','blue-hour','remove',cookie)).status,303)
  assert.deepEqual(await picks(cookie),[])
  assert.deepEqual(await picks(other),['after-rain'])
  const enhanced = cookie => server.get(detail,{method:'POST',redirect:'manual',
    headers:{origin:server.url,accept,...cookie?{cookie}:{}},body:new URLSearchParams({slug:'blue-hour',intent:'save'})})
  const first=await enhanced(reserve?await prepare():undefined)
  assert.equal(first.status,reserve?200:303)
  assert.equal(first.headers.has('set-cookie'),!reserve)
  if(reserve)assert.deepEqual((await first.json()).data.initial,['blue-hour'])
  const repeat=await enhanced(cookie)
  assert.equal(repeat.status,200)
  assert.equal(repeat.headers.has('location'),false)
  assert.equal(repeat.headers.get('cache-control'),'private, no-store')
  const updated=await repeat.json()
  assert.deepEqual(updated.data.initial,['blue-hour'])
  assert.equal(updated.actionData,undefined)
  assert.deepEqual(await picks(other),['after-rain'])
  return {cookie,other}
}

// Simulate two delivered initial responses from an empty cookie jar.
// Send every cookie the browser kept, including the late page's header.
async function overlap(server) {
  async function read(cookie='',expected=200){
    const reply=await server.get('/saved',{headers:{accept,cookie}})
    assert.equal(reply.status,expected)
    assert.match(reply.headers.get('cache-control')??'',/no-store/)
    const body=await reply.text()
    assert.doesNotMatch(body,/runout(?:_tab_)?=|[a-f0-9]{48}/)
    return {values:reply.headers.getSetCookie(),picks:expected===200?JSON.parse(body).data.initial:null}
  }
  async function issue(){
    const {values,picks}=await read()
    assert.deepEqual(picks,[])
    assert.equal(values.length,2)
    const [primary,slot]=values.map(s=>s.split(';')[0])
    assert.ok(/^runout=[0-9a-f]{48}$/.test(primary))
    assert.ok(/^runout_tab_[0-9a-f]{24}=/.test(slot))
    assert.ok(slot.split('=')[1]===primary.slice(7))
    assert.ok(values.every(v=>v.endsWith('; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000')))
    return {primary,slot,all:primary+'; '+slot}
  }
  async function save(cookie,slug='blue-hour',expected=303){
    const reply=await server.get('/',{method:'POST',redirect:'manual',headers:{cookie,origin:server.url},
      body:new URLSearchParams({slug,intent:'save'})})
    assert.equal(reply.status,expected)
    assert.equal(reply.headers.has('set-cookie'),false)
    await reply.text()
  }
  const a=await issue(),b=await issue(),other=await issue()
  assert.equal(new Set([a,b,other].map(s=>s.slot.split('=')[0])).size,3)
  await save(a.all)
  const late=b.all+'; '+a.slot
  // An action may beat the first read after the late Set-Cookie.
  await save(late,'after-rain')
  const visible=['after-rain','blue-hour']
  const reconciled=await read(late)
  assert.deepEqual(reconciled.picks,visible)
  assert.equal(reconciled.values.length,2)
  assert.ok(reconciled.values[0].startsWith(a.primary+'; HttpOnly; Path=/; SameSite=Lax; Max-Age='))
  assert.ok(reconciled.values[1]===b.slot.split('=')[0]+'=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0')
  assert.deepEqual((await read(a.primary)).picks,visible)
  assert.deepEqual((await read(b.primary)).picks,[])
  // No primary cookie, or a primary without its own slot, cannot select
  // another shelf. Two active reservations must fail without merging.
  await save(a.slot,'blue-hour',401)
  assert.deepEqual((await read(a.slot)).picks,[])
  assert.deepEqual((await read(other.primary+'; '+a.slot+'; '+b.slot)).picks,[])
  await save(other.all)
  const ambiguous=other.all+'; '+a.slot
  await save(ambiguous,'after-rain',409)
  await read(ambiguous,409)
  assert.deepEqual((await read(other.all)).picks,['blue-hour'])
  assert.deepEqual((await read(a.all)).picks,visible)
  const excess=[a.all,...Array.from({length:32},(_,i)=>
    'runout_tab_'+i.toString(16).padStart(24,'0')+'='+a.primary.slice(7))].join('; ')
  await read(excess,409)
  await save(excess,'after-rain',409)
  assert.deepEqual((await read(a.all)).picks,visible)

  // If neither page has saved yet, a single transaction takes the
  // current key and retires any other pending key sent with the form.
  const first=await issue(),second=await issue()
  const both=second.all+'; '+first.slot
  await Promise.all([save(both),save(both)])
  await save(first.all,'after-rain',409)
  assert.deepEqual((await read(second.all)).picks,['blue-hour'])
}

async function browse(server,driver,js) {
  const context=await driver.newContext({javaScriptEnabled:js,viewport:{width:js?1280:390,height:844}})
  try {
    const tab=await context.newPage()
    tab.setDefaultTimeout(7000)
    const errors=watchErrors(tab)
    const writes=[]
    tab.on('request',req=>{ if(req.method()==='POST') writes.push(new URL(req.url()).pathname) })
    await tab.goto(server.url+'/')
    if (js) {
      await tab.locator('html[data-bless-ready="true"]').waitFor()
      await tab.evaluate(()=>window.header=document.querySelector('.mast'))
      await tab.getByLabel('List view').click()
    }
    assert.equal(await tab.locator('.counter').innerText(),'0')
    await tab.getByLabel('Search records',{exact:true}).fill('Blue Hour')
    await tab.getByLabel('Search records',{exact:true}).press('Enter')
    await tab.locator('ul.shelf > li:only-child').waitFor()
    await tab.locator('.counter').waitFor()
    await tab.locator(button).waitFor()
    await tab.locator(button).focus()
    await tab.keyboard.press('Enter')
    await tab.locator(saved).waitFor()
    assert.equal(await tab.locator('.counter').innerText(),'1')
    if (js) assert.equal(await tab.locator(button+':focus').count(),1)
    assert.equal(new URL(tab.url()).searchParams.get('q'),'Blue Hour')
    await tab.locator('a[href="'+detail+'"]').click()
    await tab.locator('article '+saved).waitFor()
    assert.equal(await tab.locator('.counter').innerText(),'1')
    if (js) await tab.locator('h1:focus').waitFor()
    await tab.locator(button).focus()
    await tab.keyboard.press('Enter')
    await tab.locator(button+'[aria-pressed=false]').waitFor()
    assert.equal(await tab.locator('.counter').innerText(),'0')
    if (js) assert.equal(await tab.locator(button+':focus').count(),1)
    // A WebKit pointer click can focus the containing region. Check the
    // actual browser focus at submit in addition to both keyboard cases.
    if (js) await tab.evaluate(()=>document.addEventListener('submit',()=>{
      window.submissionFocus=document.activeElement
    },{capture:true,once:true}))
    await tab.locator(button).click()
    await tab.locator(saved).waitFor()
    if (js) assert.ok(await tab.evaluate(()=>window.submissionFocus===document.activeElement))
    await tab.locator('.saved-link').click()
    await tab.locator('.shelf '+saved).waitFor()
    if (js) {
      assert.equal(await tab.locator('.shelf').getAttribute('data-view'),'list')
      await tab.goBack()
      await tab.locator('article '+saved).waitFor()
      await tab.goForward()
      await tab.locator('.shelf '+saved).waitFor()
      assert(await tab.evaluate(()=>window.header===document.querySelector('.mast')))
    }
    await tab.locator(button).click()
    await tab.locator('.saved-empty').waitFor()
    assert.equal(await tab.locator('.counter').innerText(),'0')
    assert.deepEqual(writes,['/',detail,detail,'/saved'])
    await tab.reload()
    await tab.locator('.saved-empty').waitFor()
    assert.deepEqual(errors,[])
  } finally {await context.close()}
}

async function run(reserve) {
  const variant=join(home,reserve?'current':'published-benchmark')
  const app=join(variant,'record-shop')
  const work=join(app,packed?'.vessel':'.bless','build')
  createShop(app,{sdk:packed?'vessel-react':'blessjs',reserve})
  const bin=packed?testSDK(app):cli
  const env={...process.env, VESSEL_RUNTIME_CACHE:join(home,'cache'), npm_config_offline:'true'}
  command(app,['build','--standalone',...packed?['--offline']:[]],env,bin)
  const manifest=json(join(work,'manifest.json'))
  assert.deepEqual(manifest.routes.filter(r=>r.browser.action).map(r=>r.pattern).sort(),['/','/records/[slug]','/saved'])
  for (const a of manifest.assets.filter(a=>a.path.endsWith('.js')))
    assert.doesNotMatch(text(join(work,a.file)),/BLESS_SHOP_SERVER_ONLY|INSERT INTO picks|Choose Save or Remove|node:sqlite|pending_shelves|first_saves|runout_tab_/)
  async function start(engine,db) {
    const state={BLESS_SHOP_DB:db,VESSEL_SHOP_DB:db}
    return engine==='standalone' ? launch(join(app,'dist/record-shop'),{cwd:home,env:state,workers:4}) :
      serve(app,{engine,bin,env:{...env,...state}})
  }
  const stores=new Map()
  const driver=process.argv.includes('--browser') ? await testBrowser() : null
  try {
    for (const engine of ['node','blood','standalone']) {
      const db=join(variant,engine+'.sqlite')
      const server=await start(engine,db)
      try {
        stores.set(engine,{db,...await contract(server,reserve)})
        if(reserve)await overlap(server)
        if (driver) for (const js of [false,true]) await browse(server,driver,js)
        console.log(engine,reserve?'reserved':'benchmark','verified the shop, private sessions and validation'+(driver?' with keyboard focus, history, persistent view and no-script saves':''))
      } finally {await server.stop()}
    }
  } finally { await driver?.close() }
  return {stores,start}
}

// The SDK rehearsal uses the same application on both sides. Separately
// check the example's additive tables on a real pre-reservation shop file.
// Only the updated application can promote a pending key.
async function migrate(previous,current,from,to) {
  const {db,cookie,other}=previous.stores.get(from)
  async function read(server,key,expected) {
    const r=await server.get('/saved',{headers:{accept,cookie:key}})
    assert.equal(r.status,200)
    assert.equal(r.headers.get('cache-control'),'private, no-store')
    assert.equal(r.headers.has('set-cookie'),false)
    assert.deepEqual((await r.json()).data.initial,expected)
  }
  async function write(server,key,intent) {
    const r=await server.get('/',{method:'POST',redirect:'manual',
      headers:{cookie:key,origin:server.url},body:new URLSearchParams({slug:'blue-hour',intent})})
    assert.equal(r.status,303)
    assert.equal(r.headers.get('location'),'/')
    assert.equal(r.headers.has('set-cookie'),false)
  }
  const a=await previous.start(from,db)
  try {
    await read(a,cookie,['blue-hour'])
    const b=await current.start(to,db)
    try {
      await read(b,cookie,['blue-hour'])
      await read(b,other,['after-rain'])
      await write(b,cookie,'remove')
      await read(a,cookie,[])
      await write(a,cookie,'save')
      await read(b,cookie,['blue-hour'])
      const visit=await b.get('/saved',{headers:{accept}})
      assert.equal(visit.status,200)
      const fresh=visit.headers.get('set-cookie').split(';')[0]
      assert.match(fresh,/^runout=[0-9a-f]{48}$/)
      assert.ok(fresh!==cookie&&fresh!==other)
      assert.deepEqual((await visit.json()).data.initial,[])
      await write(b,fresh,'save')
      await read(a,fresh,['blue-hour'])
      await read(a,other,['after-rain'])
      await read(b,other,['after-rain'])
    } finally {await b.stop()}
    await read(a,cookie,['blue-hour'])
    await read(a,other,['after-rain'])
    console.log('Preserved existing and newly activated shelves',from,'to',to,'and back')
  } finally {await a.stop()}
}

try {
  const previous=await run(false)
  const current=await run(true)
  await migrate(previous,current,'blood','standalone')
  await migrate(previous,current,'standalone','blood')
} finally {rmSync(home,{recursive:true,force:true})}
