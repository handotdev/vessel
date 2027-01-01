import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'

test('API and ordinary page reads do not load the optional list renderer', async t => {
  const imports = []
  const hooks = registerHooks({
    load(url, context, next) {
      if (/\/list-(view|shape)\.mjs$/.test(url)) imports.push(url.split('/').at(-1))
      return next(url, context)
    }
  })
  t.after(() => hooks.deregister())
  const { startRuntime } = await import('../packages/blessjs/src/runtime.mjs')
  const directory = mkdtempSync(join(import.meta.dirname, '.views-'))
  t.after(() => rmSync(directory, { recursive:true, force:true }))
  writeFileSync(join(directory, 'api.mjs'), 'export const GET = () => Response.json({ok:true})')
  writeFileSync(join(directory, 'page.mjs'), `
    import { createElement as h } from 'react'
    export function load({request}) { return new URL(request.url).searchParams.get('q') }
    export default function Page({data}) { return h('p',null,data) }
  `)
  writeFileSync(join(directory, 'layout.mjs'), `
    import { createElement as h } from 'react'
    export default function Layout({children}) { return h('main',null,children) }
  `)
  const page = { kind:'page', server:['page.mjs'], loader:true, js:[], browser:{css:[]} }
  const routes = [
    { kind:'api', id:'a', pattern:'/health', server:['api.mjs'] },
    { ...page, id:'b', pattern:'/ordinary' },
    { ...page, id:'c', pattern:'/direct', direct:true },
    { ...page, id:'d', pattern:'/layout', lists:true, server:['layout.mjs','page.mjs'] }
  ]
  const manifest = { id:'test', routes, assets:[] }
  const runtime = startRuntime({ directory, manifest, engine:'node' })
  try {
    runtime.server.listen(0, '127.0.0.1')
    await once(runtime.server, 'listening')
    const origin = 'http://127.0.0.1:' + runtime.server.address().port
    const get = async path => {
      const response = await fetch(origin + path)
      assert.equal(response.status, 200)
      return response
    }
    assert.deepEqual(await (await get('/health')).json(), {ok:true})
    assert.match(await (await get('/ordinary?q=regular')).text(), /<p>regular<\/p>/)
    assert.deepEqual(imports, [])
    // Overlap first loads. Both layouts and the direct page must receive
    // exactly their own components and the current request's loader value.
    for (const batch of ['first','warm']) {
      await Promise.all(Array.from({length:12}, async (_,i) => {
        const path = i % 2 ? '/layout' : '/direct'
        const text = batch + '-' + i
        const body = await (await get(path + '?q=' + text + '%3C')).text()
        const paragraph = '<p>' + text + '&lt;</p>'
        const content = i % 2 ? '<main>' + paragraph + '</main>' : paragraph
        assert.ok(body.includes('<div id="bless">' + content + '</div>'), body)
      }))
      assert.deepEqual(imports.toSorted(), ['list-shape.mjs','list-view.mjs'])
    }
  } finally {
    await runtime.close()
  }
})
