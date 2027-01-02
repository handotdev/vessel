import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createElement as h, Fragment } from 'react'
import { renderToString as server } from 'react-dom/server'
import { renderToString as edge } from 'react-dom/server.edge'
import { compiler } from '../packages/blessjs/src/build.mjs'
import { renderDocumentBody } from '../packages/blessjs/src/list-view.mjs'
import { pageTree } from '../packages/blessjs/src/tree.mjs'
import { root, text } from './support.mjs'

const cases = [0, -0, -107, 0.25, 2e40, 1e-7, '', '🍋', '\r\n\u0000', '\ud800', '\udfff',
  'a "quote"', "'&<>", '&lt;', '</p></div><script>throw 1</script>', '<!--\u2028\u2029-->']

test('direct page bodies preserve the complete React root, escaping and text boundaries',()=>{
  for (const render of [server, edge]) {
    const component = ({data:[x,y]})=>h('main',{role:'main',className:'frame'},
      h('h1',{id:x,title:y,'aria-label':x},x,y),h('p',{'data-value':y},x,['',true,null,[y,0]],false,'>',x),
      h('ul',null,[x,y,'last'].map((v,key)=>h('li',{key},v,' ',key))))
    const pages = [{default:component}]
    for (const x of cases) for (const y of cases) {
      const data = [x,y]
      const html = renderDocumentBody(pages,data,()=>assert.fail('unexpected fallback'))
      assert.equal(html,render(pageTree(pages,data)))
      assert.doesNotMatch(html,/<script>/)
    }
  }
})

test('React gets unsupported markup and invalid values exactly once',()=>{
  for (const render of [server, edge]) {
    for (const item of [
      h('title',null,'Title'),h('img',{src:'/thumb.png',alt:'cover'}),
      h('a',{href:'/album'},'album'),h('form',null,h('input',{defaultValue:'draft'})),
      h('span',{className:null}),h('span',{'data-value':false}),h('p',{style:{color:'red'}},'label'),
      h(Fragment,null,'fragment'), h('p',null,42n),
      Array.from({length:66}).reduce(child=>h('b',null,child),'deep')
    ]) {
      let calls = 0, renders = 0
      const pages = [{default:()=>{ calls++;return h('article',null,'before',item,'after') }}]
      const expected = render(pageTree(pages,null))
      calls = 0
      assert.equal(renderDocumentBody(pages,null,view=>{ renders++;return render(view) }),expected)
      assert.equal(calls,1)
      assert.equal(renders,1)
    }
    const bad = [{default:({data})=>h('main',null,data)}]
    const invalid = {wrapped:'object'}
    assert.throws(()=>renderDocumentBody(bad,invalid,render),/Objects are not valid|#31/)
    assert.throws(()=>renderDocumentBody([{default:()=>{throw Error('page failed')}}],null,render),/page failed/)
  }
})

test('only an immutable, layout-free HTML view with a loader can skip React traversal',async t=>{
  mkdirSync(join(root,'.work'),{recursive:true})
  const dir=mkdtempSync(join(root,'.work/direct-render-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  writeFileSync(join(dir,'tsconfig.json'),text('tests/fixture/tsconfig.json'))
  function put(file,source) {
    const path=join(dir,'app',file)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,source)
  }
  const loader='export function load(){return {value:"record"}}\n'
  const page='export default function Page({data}){return <main><h1>{data.value}</h1></main>}'
  const body=loader+page
  put('page.tsx',body)
  put('anonymous/page.tsx',loader+page.replace('Page(','('))
  put('cache/page.tsx','export const cache={seconds:30}\n'+body)
  put('static/page.tsx','export default function Page(){return <main>Title</main>}')
  put('layout/layout.tsx','export default function Layout({children}){return <section>{children}</section>}')
  put('layout/page.tsx',body)
  put('control/page.tsx',"import {useState} from 'react'\n"+body.replace('return <main>','useState(0);return <main>'))
  put('form/page.tsx','export function action(){return {ok:true}}\n'+body)
  put('stream/page.tsx','export const stream=true\n'+body)
  put('replacement/page.tsx',body.replace('return {value:',"Page=()=> <div>Replacement</div>;return {value:"))
  put('pragma/page.tsx','/** @jsxImportSource react */\n'+body)
  put('indirect/page.tsx',body.replace('return {value:',"const word='eval';return {value:"))
  put('child/page.tsx',loader+'function Text(){return <p>Text</p>}\n'+page.replace('<h1>{data.value}</h1>','<Text/>'))
  for (const dev of [false,true]) {
    const build=compiler(dir,join(dir,dev?'.bless/dev':'.bless/build'),dev)
    try {
      const {routes}=await build.run()
      assert.deepEqual(routes.filter(route=>route.direct).map(route=>route.pattern).sort(),dev?[]:['/','/anonymous','/cache'])
      for(const route of routes){
        assert(!Object.hasOwn(route.browser,'direct'))
        if(route.direct)assert.deepEqual(route.js,[])
      }
    } finally {await build.dispose()}
  }
})
