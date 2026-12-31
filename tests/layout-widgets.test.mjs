import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { compiler } from '../packages/blessjs/src/build.mjs'
import { exportSite } from '../packages/blessjs/src/export.mjs'
import { parsePage } from '../packages/blessjs/src/split.mjs'
import { widgetPlan } from '../packages/blessjs/src/widget-plan.mjs'
import { json, root, text } from './support.mjs'

function project(t) {
  mkdirSync(join(root,'.work'),{recursive:true})
  const dir = mkdtempSync(join(root,'.work/layout-islands-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const put = (file,code) => {
    const path = join(dir,'app',file)
    mkdirSync(dirname(path),{ recursive:true })
    writeFileSync(path,code)
  }
  writeFileSync(join(dir,'tsconfig.json'),text('tests/fixture/tsconfig.json'))
  return { dir,put,target:join(dir,'.bless/build') }
}

const counter = `import { useState } from 'react'
  function Counter({start}:{start:number}) {
    const [value, set] = useState(start)
    return <button onClick={()=>set(value+1)}>{value}</button>
  }`
const control = n => '<aside><Counter start={' + n + '}/></aside>'
const layout = (body,code=counter) => `import type { ReactNode } from 'react'
  ${code}
  export default function Layout({children}:{children:ReactNode}) {
    return <section>${body}</section>
  }`
const plain = `export const prerender=true
  export function load(){return {name:"Field",privateField:"OMIT_FROM_HYDRATION"}}
  export default function Page({data}:{data:{name:string}}) {
    return <main><p>CATALOG_FROM_SERVER</p>{data.name}</main>
  }`

test('a layout control can surround one fixed children slot but never move or repeat the slot', () => {
  const analyze = code => widgetPlan(parsePage(code,'layout.tsx'),code,{},true)
  const got = analyze(layout(control(1)+'{children}'+control(2)))
  assert.deepEqual(got.order,['Counter','Counter'])
  assert.equal(got.slot,1)
  for (const body of ['', '{children}{children}', '{true && <main>{children}</main>}',
    '<form>{children}</form>', '<div><Counter start={children}/></div>', '{children && null}']) {
    assert(!analyze(layout(body+control(0))),body)
  }
  assert(!analyze(layout('{children}'+control(0)).replace('return <section>','useState(0); return <section>')))
})

test('two pages share a layout entry without shipping the router, layout shell or loader data', async t => {
  const {dir,put,target} = project(t)
  put('Counter.tsx',counter.replace('function Counter','export function Counter'))
  put('layout.tsx',layout('<h1>SHARED_SERVER_SHELL</h1>'+control(4)+'{children}',
    'import { Counter } from "./Counter"'))
  put('page.tsx',plain)
  put('other/page.tsx',plain)
  put('Title.tsx','export function Title({name}:{name:string,unused:string}){return <h3>{name}</h3>}')
  put('content/page.tsx','import {Title} from "../Title"\n'+plain.replace('{name:string}', '{name:string,privateField:string}')
    .replace('<p>CATALOG_FROM_SERVER</p>{data.name}', '<aside><Title name={data.name} unused={data.privateField}/></aside>'))
  await exportSite(dir)
  const manifest=json(join(target,'manifest.json'))
  assert.equal(manifest.index,null)
  assert.equal(manifest.boot,null)
  const [first,second,third]=manifest.routes
  assert.deepEqual(third.js,first.js)
  assert.deepEqual(manifest.routes.map(r=>r.widgets),[['Counter'],['Counter'],['Counter']])
  const content=text(join(dir,'dist/content/index.html'))
  assert.match(content,/<h3>Field<\/h3>/)
  assert.doesNotMatch(content,/OMIT_FROM_HYDRATION/)
  assert.deepEqual(first.widgets,['Counter'])
  assert.deepEqual(first.js,second.js)
  assert(first.js.length)
  assert.equal(manifest.assets.filter(a=>a.path.includes('islands-')).length,1)
  for(const path of first.js){
    const code=text(join(target,manifest.assets.find(a=>a.path===path).file))
    assert.doesNotMatch(code,/CATALOG_FROM_SERVER|SHARED_SERVER_SHELL|OMIT_FROM_HYDRATION/)
  }
  const body=text(join(dir,'dist/index.html'))
  assert.match(body,/<aside data-vessel-root="0"><button>4<\/button><\/aside><main>/)
  assert.match(body,/CATALOG_FROM_SERVER/)
  assert.doesNotMatch(body,/OMIT_FROM_HYDRATION|"modules"/)
})

test('nested layout controls and a page control use DOM order, even when each module reuses the same name', async t => {
  const {dir,put}=project(t)
  put('layout.tsx',layout(control(1)+'<div>{children}</div>'+control(5)))
  put('page.tsx',plain)
  put('shop/layout.tsx',layout('{children}',''))
  put('shop/nested/layout.tsx',layout(control(2)+'{children}'+control(4)))
  put('shop/nested/page.tsx',counter+'\nexport default function Page(){return <main>'+control(3)+'</main>}')
  await exportSite(dir)
  const html=text(join(dir,'dist/shop/nested/index.html'))
  assert.deepEqual([...html.matchAll(/<aside data-vessel-root="(\d+)"><button>(\d+)<\/button>/g)].map(m=>m.slice(1)),
    [['0','1'],['1','2'],['2','3'],['3','4'],['4','5']])
  assert.deepEqual(JSON.parse(html.match(/<script[^>]*id="__bless"[^>]*>(.*?)<\/script>/s)[1]).islands,
    [1,2,3,4,5].map(n=>[['start',n]]))
})

test('recheck shared imports and retain full hydration for unproven shells or interactive pages', async t => {
  const {dir,put,target}=project(t)
  put('layout.tsx',layout('{children}'+control(2),'import { Counter } from "./Counter"'))
  const module=counter.replace('function Counter','export function Counter')
  put('Counter.tsx',module)
  put('page.tsx',plain)
  put('live/page.tsx',counter+'\nexport default function Live(){useState(0);return <main>Live</main>}')
  put('withHooks/layout.tsx',layout('{children}').replace('return <section>', 'useState(1);return <section>'))
  put('withHooks/page.tsx',plain)
  const build=compiler(dir,target)
  t.after(()=>build.dispose())
  const first=await build.run()
  assert(first.boot)
  for(const route of first.routes){
    assert.equal(!!route.browser.islands,route.file==='app/page.tsx',route.file)
    assert.equal(route.js.includes(first.boot),route.file!=='app/page.tsx',route.file)
  }
  put('Counter.tsx','console.info("side effect");\n'+module)
  const next=await build.run()
  assert.ok(next.routes.every(route=>!route.browser.islands&&route.js.includes(next.boot)))
})
