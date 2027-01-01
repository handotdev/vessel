// Exercise cold and reused stylesheets in every release browser.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { testBrowser } from './release-browser.mjs'
import { build, command, json, root, serve, text, watchErrors } from './support.mjs'

function fixture(dir) {
  function put(file, body) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), body)
  }
  put('tsconfig.json', text(join(root, 'tests/fixture/tsconfig.json')))
  put('vessel.config.json', JSON.stringify({
    redirects: [{ source: '/old/[...path]', destination: '/docs/[...path]#intro' }]
  }))
  put('app/layout.tsx', `
    import { Link } from 'blessjs'
    import './base.css'
    export default function Layout({children}: {children: React.ReactNode}) {
      return <main><nav>
        <Link href="/">Home</Link>
        <Link href="/docs/caf%C3%A9/start">Guide</Link>
        <Link href="/docs/caf%C3%A9/start#intro">Introduction</Link>
        <Link href="/missing">Missing</Link>
        <Link href="/docs/broken">Broken</Link>
        <Link href="/old/new/path?q=1">Old guide</Link>
        <Link href="/docs/partner">Partner</Link>
      </nav>{children}</main>
    }
  `)
  put('app/base.css', 'h1 { color: rgb(16, 16, 16) } main { min-height: 3000px }')
  put('app/page.tsx', `
    import { useState } from 'react'
    import { Link } from 'blessjs'
    export default function Home() {
      const [failed, setFailed] = useState(false)
      if (failed) throw Error('expected client render failure')
      return <><h1>Welcome</h1><button onClick={() => setFailed(true)}>Crash</button>
        <input aria-label="Search" /><Link href="#">Top</Link></>
    }
  `)
  put('app/docs/[...parts]/page.tsx', `
    import type { LoadContext, PageProps } from 'blessjs'
    import './guide.css'
    if (typeof document !== 'undefined') document.documentElement.dataset.guideEvaluated = 'yes'
    export function generateStaticParams() { return [{ parts: ['café', 'start'] }] }
    export function load({params}: LoadContext<never, 'parts'>) {
      if (params.parts[0] === 'broken') throw Error('private loader error')
      if (params.parts[0] === 'partner')
        throw new Response(null, { status: 303, headers: { location: 'https://partner.example/start' } })
      return params.parts.join(' / ')
    }
    export default function Guide({data}: PageProps<typeof load>) {
      return <><h1 id="intro">{data}</h1><a id="next" href="#next">Next section</a></>
    }
  `)
  put('app/docs/[...parts]/guide.css', 'h1 { color: rgb(90, 10, 30) }')
  for (const [name, heading] of [['404','Custom missing'], ['error','Custom failure']]) {
    put('app/' + name + '.tsx', `
      import type { ErrorPageProps } from 'blessjs'
      export default function Status({data}: ErrorPageProps) { return <h1>${heading} {data.status}</h1> }
    `)
  }
}

const ready = page => page.locator('html[data-bless-ready="true"]').waitFor()
const click = (page, name) => page.getByRole('link', { name, exact: true }).click()
const heading = (page, name) => page.getByRole('heading', { name, exact: true }).waitFor()

async function checkInitialScripts(browser, url, dir) {
  const { boot, routes } = json(join(dir, '.bless/build/manifest.json'))
  const expected = routes.find(route => route.pattern === '/').js.filter(path => path !== boot)
  assert.ok(expected.length > 0, 'exercise an interactive page with dependencies')
  for (const javaScriptEnabled of [false, true]) {
    const page = await browser.newPage({ javaScriptEnabled })
    page.setDefaultTimeout(7000)
    const gate = Promise.withResolvers()
    const scripts = []
    page.on('response', res => {
      const path = new URL(res.url()).pathname
      if (path.endsWith('.js')) scripts.push(path)
    })
    try {
      if (javaScriptEnabled) {
        // Keep the entry script from importing anything. Its dependencies
        // should already be downloading via the hints in the document.
        await page.route(url + boot, async route => {
          await gate.promise
          await route.continue()
        })
        const responses = await Promise.all([
          ...expected.map(path => page.waitForResponse(url + path)), page.goto(url, { waitUntil: 'commit' })
        ])
        for (const response of responses) assert.equal(response.status(), 200)
        assert.deepEqual(scripts.toSorted(), expected.toSorted())
        gate.resolve()
        await ready(page)
      } else {
        await page.goto(url, { waitUntil: 'networkidle' })
        await heading(page, 'Welcome')
        assert.deepEqual(scripts, [], 'a reader with scripting disabled should download no modules')
        assert.equal(await page.locator('html[data-bless-ready]').count(), 0)
      }
      const hints = await page.locator('link[rel="modulepreload"]').evaluateAll(
        links => links.map(link => new URL(link.href).pathname))
      assert.deepEqual(hints.toSorted(), expected.toSorted())
    } finally {
      gate.resolve()
      await page.close()
    }
  }
}

async function checkServer(browser, dir) {
  const server = await serve(dir, { engine: 'node' })
  try {
    await checkInitialScripts(browser, server.url, dir)
    async function freshTab(){
      const page = await browser.newPage()
      page.setDefaultTimeout(7000)
      const errors = watchErrors(page)
      const documents = []
      page.on('request', req => { if (req.resourceType() === 'document') documents.push(req.url()) })
      await page.goto(server.url)
      await ready(page)
      return {page,errors,documents}
    }
    let {page,errors,documents} = await freshTab()
    async function visit(link, path, title, status) {
      const [response] = await Promise.all([
        page.waitForResponse(res => res.url() === server.url + path && res.request().resourceType() === 'fetch'),
        click(page, link)
      ])
      assert.equal(response.status(), status)
      assert.doesNotMatch(await response.text(), /private loader error/)
      await heading(page, title)
      assert.equal(page.url(), server.url + path)
    }
    // The loader fails before the predicted Guide script finishes. The
    // server's error page must render without waiting for that script.
    const { routes, assets, index } = json(join(dir, '.bless/build/manifest.json'))
    const guide = routes.find(route => route.pattern === '/docs/[...parts]')
    const map = json(join(dir, '.bless/build', assets.find(a => a.path === index).file))
    assert.equal(map.find(item => item.pattern === '/').css, undefined, 'omit common layout styles')
    const css = guide.browser.css.at(-1)
    assert.deepEqual(map.find(item => item.pattern === guide.pattern).css, [css])
    const color = () => page.locator('h1').evaluate(el => getComputedStyle(el).color)
    const script = server.url + guide.browser.modules.at(-1)
    const gate = Promise.withResolvers()
    await page.route(script, async route => {
      await gate.promise
      await route.continue()
    }, { times: 1 })
    try {
      await Promise.all([
        page.waitForRequest(script),
        visit('Broken', '/docs/broken', 'Custom failure 500', 500)
      ])
    } finally { gate.resolve() }
    assert.equal(await color(), 'rgb(16, 16, 16)', 'a failed route cannot activate predicted styles')
    await page.goBack()
    await heading(page, 'Welcome')
    await page.waitForFunction(url=>![...document.querySelectorAll('link[rel="modulepreload"]')].some(l=>l.href===url),script)
    assert.equal(await page.locator('html').getAttribute('data-guide-evaluated'),null)
    await visit('Guide','/docs/caf%C3%A9/start','café / start',200)
    assert.equal(await page.locator('html').getAttribute('data-guide-evaluated'),'yes')
    assert.equal(await color(),'rgb(90, 10, 30)')
    assert.deepEqual(documents,[server.url+'/'])
    assert.deepEqual(errors,[])
    await page.close()
    // Firefox can reuse the parsed sheet after the failed visit even
    // with interception enabled. Demand exactly one request on a cold tab.
    ;({page,errors,documents}=await freshTab())
    const target = '/docs/caf%C3%A9/start'
    const hold = Promise.withResolvers()
    let requests = 0, scriptRequests = 0
    page.on('request', request => {
      if (request.url() === server.url + css) requests++
      if (request.url() === script) scriptRequests++
    })
    await page.route(server.url + target, async route => {
      await hold.promise
      await route.continue()
    }, { times: 1 })
    await page.getByRole('link', { name: 'Guide', exact: true }).hover()
    assert.equal(requests, 0)
    assert.equal(scriptRequests, 0)
    const incoming = page.waitForResponse(server.url + target)
    incoming.catch(()=>{}) // The held request can outlive a failed CSS assertion.
    let evaluatedWhilePending
    try {
      // The loader is still blocked. Require the whole module to arrive
      // in parallel and remain inert until the server confirms the page.
      const [module] = await Promise.all([
        page.waitForResponse(script), page.waitForRequest(server.url + css), click(page, 'Guide')
      ])
      assert.equal(module.status(), 200)
      assert.ok((await module.body()).length > 0)
      await page.waitForFunction(href => [...document.querySelectorAll('link[data-bless-css]')]
        .some(link => link.getAttribute('href') === href && link.sheet), css)
      evaluatedWhilePending = await page.locator('html').getAttribute('data-guide-evaluated')
      assert.equal(await color(), 'rgb(16, 16, 16)', 'downloaded styles cannot change the current page')
      await page.emulateMedia({ media: 'print' })
      assert.equal(await color(), 'rgb(16, 16, 16)')
      await page.emulateMedia({ media: 'screen' })
    } finally { hold.resolve() }
    assert.equal((await incoming).status(), 200)
    assert.equal(evaluatedWhilePending,null,
      'An unconfirmed page must not run during the pending visit')
    await heading(page, 'café / start')
    assert.equal(await page.locator('html').getAttribute('data-guide-evaluated'),'yes')
    assert.equal(await color(), 'rgb(90, 10, 30)')
    assert.equal(requests, 1)
    assert.equal(scriptRequests, 1, 'import must reuse the downloaded module')
    await visit('Missing', '/missing', 'Custom missing 404', 404)
    await visit('Broken', '/docs/broken', 'Custom failure 500', 500)
    await page.goBack()
    await heading(page, 'Custom missing 404')
    await page.goBack()
    await heading(page, 'café / start')
    await page.goBack()
    await heading(page, 'Welcome')
    assert.deepEqual(errors, [])
    // Firefox prints just "Error" for an Error object. Read its message
    // while the page is live and require exactly the induced exception.
    const reported = []
    page.on('console', message => {
      if (message.type() === 'error')
        reported.push(Promise.all(message.args().map(arg => arg.evaluate(e => e?.message ?? String(e)))))
    })
    await page.getByRole('button', { name: 'Crash' }).click()
    await heading(page, 'Custom failure 500')
    await click(page, 'Home')
    await heading(page, 'Welcome')
    assert.deepEqual(documents, [server.url + '/'])
    await click(page, 'Old guide')
    await heading(page, 'new / path')
    await ready(page)
    assert.equal(page.url(), server.url + '/docs/new/path?q=1#intro')
    assert.deepEqual(await Promise.all(reported), [['expected client render failure']])
    await page.route('https://partner.example/start', route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><title>Partner</title><h1>Partner site</h1>'
    }))
    await click(page, 'Partner')
    await heading(page, 'Partner site')
    assert.equal(page.url(), 'https://partner.example/start')
    assert.equal(errors.length, 1, JSON.stringify(errors))
    await page.close()
  } finally { await server.stop() }
}

async function checkScroll(browser, dir) {
  const server = await serve(dir, { engine: 'node' })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(7000)
    const scrolled = y => page.waitForFunction(y => scrollY === y, y)
    await page.goto(server.url)
    await ready(page)
    await page.evaluate(() => scrollTo(0, 900))
    await page.reload()
    await ready(page)
    await scrolled(900)
    // The position of an earlier page also survives a refresh of the current one.
    await page.getByRole('link', { name: 'Guide', exact: true }).evaluate(link => link.click())
    await heading(page, 'café / start')
    await scrolled(0)
    await page.reload()
    await ready(page)
    await page.goBack()
    await heading(page, 'Welcome')
    await scrolled(900)
    await page.goto('data:text/html,<h1>Another site</h1>')
    await page.goBack()
    await ready(page)
    await scrolled(900)
    // Scrolling before the browser script runs takes priority.
    const gate = Promise.withResolvers()
    await page.route('**/*.js', async route => {
      await gate.promise
      await route.continue()
    })
    await page.reload({ waitUntil: 'commit' })
    await heading(page, 'Welcome')
    await page.evaluate(() => {
      window.mediaChanges=0
      const monitor=new MutationObserver(changes=>{window.mediaChanges+=changes.length})
      for(const link of document.querySelectorAll('link[data-bless-css]'))
        monitor.observe(link,{attributes:true,attributeFilter:['media']})
      scrollTo(0, 1500)
    })
    gate.resolve()
    await ready(page)
    assert.equal(await page.evaluate(()=>window.mediaChanges),0,'Hydration must preserve active stylesheets')
    await scrolled(1500)
    await page.unroute('**/*.js')
    // A new visit in the same tab starts at the top.
    await page.goto(server.url + '/docs/caf%C3%A9/start')
    await ready(page)
    await scrolled(0)

    // A cached document still has its own history if the storage write failed.
    await page.evaluate(() => scrollTo(0, 800))
    await page.getByRole('link', { name: 'Home', exact: true }).evaluate(link => link.click())
    await heading(page, 'Welcome')
    await scrolled(0)
    await page.evaluate(() => {
      // Simulate the cache lifecycle even when the test browser disables it.
      const setItem = Storage.prototype.setItem
      try {
        Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError') }
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      } finally { Storage.prototype.setItem = setItem }
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await page.goBack()
    await heading(page, 'café / start')
    await scrolled(800)

    // A link to # scrolls to the top and keeps the page's state.
    await click(page, 'Home')
    await heading(page, 'Welcome')
    await page.getByLabel('Search').fill('Blue')
    await page.evaluate(() => scrollTo(0, 900))
    const requests = []
    page.on('request', request => requests.push(request.url()))
    await page.getByRole('link', { name: 'Top', exact: true }).evaluate(link => link.click())
    await scrolled(0)
    assert.equal(page.url(), server.url + '/#')
    assert.equal(await page.getByLabel('Search').inputValue(), 'Blue')
    assert.deepEqual(requests, [])

    // A link goes to the section. Back and Forward return to where the reader left it.
    await page.goto(server.url)
    await ready(page)
    await click(page, 'Introduction')
    await heading(page, 'café / start')
    await page.waitForFunction(() => scrollY > 0)
    const section = await page.evaluate(() => scrollY)
    for (const y of [0, 700]) {
      await page.evaluate(y => scrollTo(0, y), y)
      await page.getByRole('link', { name: 'Home', exact: true }).evaluate(link => link.click())
      await heading(page, 'Welcome')
      await page.goBack()
      await heading(page, 'café / start')
      await scrolled(y)
    }
    await page.goBack()
    await heading(page, 'Welcome')
    await page.goForward()
    await heading(page, 'café / start')
    await scrolled(700)

    // A second visit to the same page has its own position. WebKit can
    // scroll to the fragment before our popstate listener runs.
    await page.getByRole('link', { name: 'Guide', exact: true }).evaluate(link => link.click())
    await scrolled(0)
    await page.evaluate(() => {
      addEventListener('popstate', () => {
        document.getElementById('intro').scrollIntoView()
      }, { capture: true, once: true })
      // Back can run before the next scroll event.
      scrollTo(0, 330)
      history.back()
    })
    await scrolled(700)
    await page.goForward()
    await scrolled(330)
    await page.goBack()
    await scrolled(700)

    // Back also restores the position between sections of the same page.
    await page.evaluate(() => {
      scrollTo(0, 800)
      document.getElementById('next').click()
    })
    await page.waitForFunction(() => scrollY < 800)
    await page.goBack()
    await scrolled(800)
    // Without a saved position, Back goes to the section.
    await page.getByRole('link', { name: 'Home', exact: true }).evaluate(link => link.click())
    await heading(page, 'Welcome')
    await page.addInitScript(() => sessionStorage.removeItem('vessel:scroll'))
    await page.reload()
    await ready(page)
    await page.goBack()
    await heading(page, 'café / start')
    await scrolled(section)
    await page.close()
  } finally { await server.stop() }
}

// Pages with an action cannot be exported, so add this one after the export.
function checkoutPage(dir) {
  mkdirSync(join(dir, 'app/checkout'))
  writeFileSync(join(dir, 'app/checkout/page.tsx'), `
    import type { ActionContext, LoadContext, PageProps } from 'blessjs'
    export function load({request}: LoadContext) {
      if (!request.headers.get('cookie')?.includes('order=ready')) return null
      throw new Response(null, { status: 303, headers: {
        location: 'https://partner.example/pay', 'set-cookie': 'order=; Path=/; Max-Age=0'
      } })
    }
    export function action({formData}: ActionContext) {
      if (formData.has('fail')) throw Error('private action error')
      return new Response(null, { status: 303, headers: { location: '/checkout', 'set-cookie': 'order=ready; Path=/' } })
    }
    export default function Checkout({pending}: PageProps<typeof load, typeof action>) {
      return <><h1>Checkout</h1><form method="post"><button disabled={pending}>Pay</button><button name="fail">Fail</button></form></>
    }
  `)
}

async function checkFormRedirect(browser, dir) {
  const server = await serve(dir, { engine: 'node' })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(7000)
    await page.route('https://partner.example/pay', route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><title>Payment</title><h1>Partner payment</h1>'
    }))
    await page.goto(server.url)
    await page.goto(server.url + '/checkout')
    await ready(page)
    const [post] = await Promise.all([
      page.waitForRequest(req => req.method() === 'POST'),
      page.getByRole('button', { name: 'Pay' }).click()
    ])
    assert.equal(post.resourceType(), 'fetch')
    await heading(page, 'Partner payment')
    // Back would redirect again if the loader had not cleared the cookie.
    await page.goBack()
    await heading(page, 'Checkout')
    await page.close()
  } finally { await server.stop() }
}

async function checkFormFailure(browser, dir) {
  const server = await serve(dir, { engine: 'node' })
  try {
    for (const javaScriptEnabled of [true, false]) {
      const page = await browser.newPage({ javaScriptEnabled })
      page.setDefaultTimeout(7000)
      await page.goto(server.url + '/checkout')
      if (javaScriptEnabled) await ready(page)
      const [post] = await Promise.all([
        page.waitForResponse(res => res.request().method() === 'POST'),
        page.getByRole('button', { name: 'Fail' }).click()
      ])
      assert.equal(post.status(), 500)
      assert.doesNotMatch(await post.text(), /private action error/)
      assert.equal(post.request().resourceType(), javaScriptEnabled ? 'fetch' : 'document')
      await heading(page, 'Custom failure 500')
      await click(page, 'Home')
      await heading(page, 'Welcome')
      await page.close()
    }
  } finally { await server.stop() }
}

async function checkStatic(browser, dist) {
  // Serve exported bytes only. There is no JSON navigation endpoint.
  const files = new Set(readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)))
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname)
    let file = join(dist, path)
    if (!files.has(file)) file = join(file, 'index.html')
    if (!files.has(file)) return res.writeHead(404).end()
    res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' :
      file.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8')
    res.end(readFileSync(file))
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + server.address().port
    const page = await browser.newPage()
    page.setDefaultTimeout(7000)
    const errors = watchErrors(page)
    const requests = []
    page.on('request', req => {
      if (['document','fetch'].includes(req.resourceType())) requests.push([req.resourceType(), req.url()])
    })
    await page.goto(origin)
    await ready(page)
    await click(page, 'Guide')
    await heading(page, 'café / start')
    await ready(page)
    await click(page, 'Home')
    await heading(page, 'Welcome')
    await ready(page)
    assert.deepEqual(requests, ['/', '/docs/caf%C3%A9/start', '/'].map(path => ['document', origin + path]))
    assert.deepEqual(errors, [])
    await page.close()
  } finally { server.closeAllConnections(); server.close() }
}

mkdirSync(join(root, '.work'), { recursive: true })
const dir = mkdtempSync(join(root, '.work/routing-browser-'))
let browser
try {
  fixture(dir)
  command(dir, ['export'])
  browser = await testBrowser()
  await checkServer(browser, dir)
  await checkScroll(browser, dir)
  await checkStatic(browser, join(dir, 'dist'))
  checkoutPage(dir)
  build(dir)
  await checkFormRedirect(browser, dir)
  await checkFormFailure(browser, dir)
  console.log('Verified server navigation, custom error recovery, redirects, scroll restoration and hydrated static links')
} finally {
  await browser?.close()
  rmSync(dir, { recursive: true, force: true })
}
