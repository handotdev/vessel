// Exercise the source compiler or the packed SDK without installing anything
// globally. Each server gets its own database and the same real browser forms.
import assert from 'node:assert/strict'
import { testBrowser } from './release-browser.mjs'
import { testSDK } from './test-sdk.mjs'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cli, command, json, root, serve, text } from './support.mjs'
import { interactiveForms, checkBoundary, checkPosts, checkInteractive } from './form-interactive.mjs'
import { checkAccess } from './form-access.mjs'
import { addWidgets, addLayoutControls, checkWidgetGraph, checkWidgets } from './widget-browser.mjs'
import { launch } from '../standalone/tests/service.mjs'

const packed = process.argv.includes('--packed')
const browser = process.argv.includes('--browser')
const project = join(root,'examples/shelf')
const home = join(root,'.work')
mkdirSync(home, { recursive:true })
const dir = mkdtempSync(join(home,'forms-'))
const app = join(dir,'record-shelf')
const work = join(app,packed ? '.vessel' : '.bless','build')
const bin = packed ? join(app,'node_modules/vessel-react/bin/vessel.mjs') : cli
const env = { ...process.env, VESSEL_RUNTIME_CACHE:join(dir,'cache'), npm_config_offline:'true' }

function prepare() {
  mkdirSync(app)
  for (const file of ['app','tsconfig.json']) cpSync(join(project,file),join(app,file),{recursive:true})
  const preference = text(join(root,'tools/npm/framework.md')).split('## Save a preference with a form')[1]
    .match(/```tsx\n([\s\S]+?)\n```/)[1]
  mkdirSync(join(app,'app/preferences'))
  writeFileSync(join(app,'app/preferences/page.tsx'),packed ? preference : preference.replace('"vessel-react"','"blessjs"'))
  mkdirSync(join(app,'app/titles'))
  writeFileSync(join(app,'app/titles/page.tsx'),`
    import type {LoadContext,PageProps} from '${packed?'vessel-react':'blessjs'}'
    export function load({request}:LoadContext) {
      const title=request.headers.get('x-book') ?? 'Guest'
      return {books:['One','Two','Three',title], unused:'PRIVATE_BOOK_NOTE'}
    }
    export default function Page({data}:PageProps<typeof load>) {
      return <main><ul>{data.books.map((book,i)=>
        <li data-item={i} key={i} title={book}><strong>{book}</strong>#{i}</li>
      )}</ul></main>
    }`)
  if (!packed) return
  testSDK(app)
  const page = join(app,'app/page.tsx')
  writeFileSync(page,text(page).replaceAll('"blessjs"','"vessel-react"'))
}

function compile() {
  command(app,['build','--standalone',...packed ? ['--offline'] : []],env,bin)
  const report = json(join(work,'standalone.json'))
  const build = json(join(work,'manifest.json'))
  assert.equal(report.output,'dist/record-shelf')
  console.log('Built',report.target,report.js,'with',build.routes.length,'route(s)')
  return build
}

async function start(engine, db, mode='start') {
  return engine==='standalone'
    ? launch(join(app,'dist/record-shelf'),{cwd:dir,env:{SHELF_DB:db}})
    : serve(app,{engine,mode,bin,env:{...env,SHELF_DB:db}})
}

const noScripts = page => assert.doesNotMatch(page,/<script|modulepreload|__bless|\.js["?]/i)
// Compile and run the copyable documentation unmodified in the packed SDK.
async function checkPreferences(server) {
  const read = async (expected,cookie) => {
    const result = await server.get('/preferences',{headers:cookie ? {cookie} : {}})
    assert.equal(result.status,200)
    const html = await result.text()
    noScripts(html)
    assert(html.replaceAll('<!-- -->','').includes('Current view: '+expected))
  }
  const save = view => server.get('/preferences',{
    method:'POST',body:new URLSearchParams({view}),headers:{origin:server.url},redirect:'manual'
  })
  await read('grid')
  const invalid = await save('unknown')
  assert.equal(invalid.status,422)
  assert.equal(invalid.headers.get('set-cookie'),null)
  const error = await invalid.text()
  assert(error.includes('Choose grid or list.'))
  noScripts(error)
  const result = await save('list')
  assert.equal(result.status,303)
  assert.equal(result.headers.get('location'),'/preferences')
  const cookie = result.headers.get('set-cookie')
  assert.match(cookie,/^view=list; HttpOnly; Path=\/; SameSite=Lax/)
  await read('list',cookie.split(';')[0])
  await read('grid')
}

async function checkShelf(server) {
  const { url } = server
  const path = '/?order=recent'
  const post = (body, headers = {origin:url}) => server.get(path, {method:'POST',body,headers,redirect:'manual'})
  const intent = (title,value='save') => new URLSearchParams({intent:value,title})
  const shelf = async cookie => {
    const response = await server.get(path,{headers:cookie ? {cookie} : {}})
    assert.equal(response.status,200)
    assert.match(response.headers.get('cache-control'),/no-store/)
    const body = await response.text()
    noScripts(body)
    assert.match(body,/<form method="post">/)
    return body
  }
  assert.match(await shelf(), /Listening shelf/)
  for (const [body,headers,status] of [
    [intent('Blue Hour'),{},403],
    [intent('Blue Hour'),{origin:'https://elsewhere.example'},403],
    [JSON.stringify({title:'Blue Hour'}),{origin:url},415],
    [intent(''),{origin:url},422],
    [new URLSearchParams('intent=save&title=A&title=B'),{origin:url},422]
  ]) {
    const response = await post(body,headers)
    assert.equal(response.status,status)
    assert.equal(response.headers.get('set-cookie'),null)
    const html = await response.text()
    noScripts(html)
    if (status===422) assert.match(html,/role="alert"/)
  }
  const denied = await server.get(path,{method:'PUT'})
  assert.equal(denied.status,405)
  assert.match(denied.headers.get('allow'),/POST/)
  const supplied='shelf='+'a'.repeat(48)
  const saved = await post(intent('Café & <Blue>'),{origin:url,cookie:supplied})
  assert.equal(saved.status,303)
  assert.equal(saved.headers.get('location'),path)
  assert.equal(saved.headers.getSetCookie().length,1)
  const cookie = saved.headers.get('set-cookie').split(';')[0]
  assert.notEqual(cookie,supplied)
  assert(!(await shelf(supplied)).includes('Café'))
  assert.match(cookie,/^shelf=[0-9a-f]{48}$/)
  assert.match(saved.headers.get('cache-control'),/no-store/)
  const savedPage = await shelf(cookie)
  assert.match(savedPage,/Café &amp; &lt;Blue&gt;/)
  assert(!savedPage.includes(cookie.slice(6)))
  assert(!(await shelf()).includes('Café'))
  assert.equal((await post(intent('Café & <Blue>'),{origin:url,cookie})).status,303)
  return cookie
}

async function browserShelf(server, driver) {
  for (const javaScriptEnabled of [false,true]) {
    const context = await driver.newContext({ javaScriptEnabled })
    try {
      const page = await context.newPage()
      const errors = [], scripts = []
      page.on('pageerror',e=>errors.push(e.message))
      page.on('request',q=>{ if (q.resourceType()==='script') scripts.push(q.url()) })
      page.setDefaultTimeout(6000)
      await page.goto(server.url+'/?from=shop')
      await page.getByRole('button',{name:'Save'}).click()
      await page.getByRole('alert').waitFor()
      await page.getByLabel('Record title').fill('Blue Hour')
      const [post] = await Promise.all([
        page.waitForResponse(r=>r.request().method()==='POST'),
        page.getByRole('button',{name:'Save'}).click()
      ])
      assert.equal(post.status(),303)
      await page.locator('li').waitFor()
      assert.equal(page.url(),server.url+'/?from=shop')
      await page.reload()
      assert.equal(await page.locator('li').count(),1)
      assert.equal(await page.locator('li span').textContent(),'Blue Hour')
      await page.getByRole('button',{name:'Remove'}).click()
      await page.locator('li').waitFor({state:'detached'})
      assert.deepEqual(scripts,[])
      assert.deepEqual(errors,[])
    } finally { await context.close() }
  }
}

async function run() {
  prepare()
  const configure = value => writeFileSync(join(app,'vessel.config.json'),JSON.stringify({maxInitialJsBytes:value}))
  const storyGraph = (build,mixed,shared=false) => {
    const route=checkWidgetGraph(work,build,mixed,shared)
    const report=JSON.parse(command(app,['explain','/story','--json'],env,bin)).build.browser
    assert.equal(report.mode,'islands')
    assert.equal(report.index,null)
    assert.equal(report.maxInitialJsBytes,100000)
    assert.deepEqual(report.widgets,route.widgets)
    return {...route,wire:report.wireBytesWithGzip}
  }
  configure(0)
  const manifest = compile()
  assert.equal(manifest.boot,null)
  assert.equal(manifest.index,null)
  assert(manifest.routes[0].browser.action)
  assert.equal(manifest.routes.find(r=>r.pattern==='/titles').lists,true)
  assert(!manifest.assets.some(a=>a.path.endsWith('.js')))
  const explanation = JSON.parse(command(app,['explain','/','--json'],env,bin)).build
  assert.equal(explanation.action,true)
  assert.equal(explanation.browser.mode,'html')
  assert.equal(explanation.browser.maxInitialJsBytes,0)
  assert.equal(explanation.browser.wireBytesWithGzip,0)
  const driver = browser ? await testBrowser() : null
  try {
    for (const engine of ['node','blood','standalone']) {
      const db = join(dir, engine+'.sqlite')
      let server = await start(engine,db)
      let cookie
      try {
        for(const value of ['Guest','"><script>end</script>&','Guest']) {
          const response=await server.get('/titles',{headers:{'x-book':value}})
          assert.equal(response.status,200)
          const body=await response.text()
          noScripts(body)
          assert.doesNotMatch(body,/PRIVATE_BOOK_NOTE/)
          const title=value==='Guest'?value:'&quot;&gt;&lt;script&gt;end&lt;/script&gt;&amp;'
          assert.ok(body.includes('<li data-item="3" title="'+title+'"><strong>'+title+'</strong>#<!-- -->3</li>'))
        }
        await checkPreferences(server)
        cookie = await checkShelf(server)
      }
      finally { await server.stop() }
      server = await start(engine,db)
      try {
        const body = await (await server.get('/',{headers:{cookie}})).text()
        assert.equal((body.match(/<li>/g) ?? []).length,1)
        assert.match(body,/Café/)
        if (driver) await browserShelf(server,driver)
        console.log(engine, 'verified form validation, session isolation, duplicate saves, restart'+(driver?' and zero script requests in both browser modes':''))
      } finally { await server.stop() }
    }
    const sdk=packed?'vessel-react':'blessjs'
    addWidgets(app,sdk)
    configure({'/':0,'/preferences':0,'/story':100000})
    const only = storyGraph(compile(),false)
    for (const engine of ['node','blood','standalone']) {
      const server=await start(engine,join(dir,engine+'.sqlite'))
      try {
        await checkWidgets(server,only,driver,false)
        console.log(engine,'verified isolated components with no router bundle or page snapshot')
      } finally { await server.stop() }
    }
    addLayoutControls(app)
    interactiveForms(app,sdk)
    const mixed=compile()
    checkBoundary(work,mixed)
    const story=storyGraph(mixed,true,true)
    for (const [engine,mode] of [['node','start'],['blood','start'],['standalone','start'],['node','dev'],['blood','dev']]) {
      const db = join(dir,engine+'-'+mode+'.sqlite')
      const server = await start(engine,db,mode)
      try {
        if (mode==='start') await checkWidgets(server,story,driver,true)
        await checkPosts(server,packed,mode==='start')
        await checkAccess(server,db,packed,mode==='start' ? driver : null)
        if (driver) await checkInteractive(server,driver)
        console.log(engine,mode,'verified dynamic actions, member access, revocation and fresh data'+(driver?' with React state, pending, redirects and history':''))
      } finally { await server.stop() }
    }
  } finally { await driver?.close() }
}

try { await run() }
finally { rmSync(dir,{recursive:true,force:true}) }
