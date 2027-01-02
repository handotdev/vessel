import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createElement as h, Fragment } from 'react'
import { renderToString as render } from 'react-dom/server'
import { compiler } from '../packages/blessjs/src/build.mjs'
import { compactLists } from '../packages/blessjs/src/list-view.mjs'
import { pageTree } from '../packages/blessjs/src/tree.mjs'
import { renderWidgets } from '../packages/blessjs/src/widget-server.mjs'
import { root, text } from './support.mjs'

const row = (value, key) => h('li',{key, 'data-id':key, 'aria-label':value, className:'field'},
  h('b',null,value), '$', key, false, '', null, key, h('span',null,' & ',value))
const repeated = leaf => h('ul',null,...['first','second','third'].map(row),leaf)

test('list markup matches React for adjacent text, escaped data, nested arrays and mixed siblings',()=>{
  const inputs = [0, -1, 0.1, 1e25, -0, 1e-12, '', 'plain', 'Café 🚲', '\r\n\u0000\u2028\u2029',
    '\ud800', '\udfff', '\u00a0', '&quot;', '\'"> <!-- --> & </li></ul><script>alert(1)</script>']
  for (let i=0;i<256;i++) {
    const value=inputs[i%inputs.length]
    const next=inputs[(i*13+Math.floor(i/inputs.length))%inputs.length]
    const view=repeated(h('li',{id:value, title:next, role:'listitem', 'data-extra_1':next},
      value,['',null, true, [next,0]],false,'>',h('span',null,next),next))
    const result=compactLists(view)
    assert.equal(typeof result.props.dangerouslySetInnerHTML?.__html,'string')
    assert.equal(render(result),render(view))
    assert.doesNotMatch(render(result),/<script>/)
    const mixed=h('main',null,h('header',null,'title'),view,h('aside',null,'end'))
    assert.equal(render(compactLists(mixed)),render(mixed))
  }
})

test('unsupported hosts, values and attributes keep the original React tree',()=>{
  let calls=0
  function Component() { calls++;return h('i',null,'hello') }
  for (const leaf of [
    h('img',{src:'/cover.jpg',alt:''}), h('input',{defaultValue:'draft'}), h('a',{href:'/new'},'next'),
    h('script',{src:'/client.js'}),h('title',null,'page'),h('style',null,'p {}'),
    h('li',{style:{color:'red'}},'paint'), h('li',{ref:null},'ref'),
    h('li',{'data-size':false}),h('li',{className:null}),h('li',{tabIndex:1}),h('li',{onClick(){}}),
    h('li',{dangerouslySetInnerHTML:{__html:'<em>from React</em>'}}),
    h('li',null,h(Fragment,null,'nested')),h('li',null,h(Component)), h('li',null,42n),h('li',null,{}),
    h('li',{'data-x\" title': 'ignored'}),h('li',{title:{toString(){throw Error('unexpected coercion')}}}),
    true,'text',null
  ]){
    const view=repeated(leaf)
    assert.equal(compactLists(view),view)
  }
  assert.equal(calls,0)
  const deep=repeated(Array.from({length:70}).reduce(child=>h('li',null,child),'end'))
  assert.equal(render(compactLists(deep)),render(deep))
  const form=h('form',null,repeated(row('test',4)))
  assert.equal(compactLists(form),form)
  const invalid=repeated(h('li',null,{not:'text'}))
  assert.throws(()=>render(compactLists(invalid)),/Objects are not valid/)
})

test('the same layout, control and private rows render once with either control placement',()=>{
  const items=['One', 'Two', 'Three', 'Four', 'Five']
  const data={items,private:'NEVER_SEND_THIS'}
  let pages=0,controls=0,layouts=0
  function Button() {controls++; return h('button',null,'more')}
  const island=()=>h('aside',null,h(Button))
  for(const position of ['page','layout','none']){
    const components=[{default:({children})=>{
      layouts++
      return h('main',null,position==='layout' && island(),children)
    }},{default:({data})=>{
      pages++
      return h('section',null,position==='page' && island(),h('ul',null,data.items.map(row)))
    }}]
    const view=lists=>position==='none'? {markup:render(pageTree(components,data,undefined,lists))} :
      renderWidgets(components,data,undefined,1,render,position==='layout'?[0]:undefined,lists)
    pages=controls=layouts=0
    const expected=view()
    pages=controls=layouts=0
    let calls=0
    const actual=view(node=>{
      const fast=compactLists(node)
      assert.notEqual(fast,node)
      calls++
      return fast
    })
    assert.deepEqual(actual,expected)
    assert.equal(calls,1)
    assert.equal(pages,1)
    assert.equal(controls,position==='none'?0:1)
    assert.equal(layouts,1)
    assert.doesNotMatch(JSON.stringify(actual),/NEVER_SEND_THIS/)
  }
})

test('only a verified production server shell can select the list optimization',async t=>{
  mkdirSync(join(root,'.work'),{recursive:true})
  const dir=mkdtempSync(join(root,'.work/list-render-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  writeFileSync(join(dir,'tsconfig.json'),text('tests/fixture/tsconfig.json'))
  function put(file,source){
    const path=join(dir,'app',file)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,source)
  }
  const list=`export function load(){return {items:['a','b','c','d']}}
    export default function Page({data}){
      return <section><ul>{data.items.map(name=><li key={name}>{name}</li>)}</ul></section>
    }`
  const counter=`import {useState} from 'react'
    function Count(){const [n,set]=useState(0);return <button onClick={()=>set(n+1)}>{n}</button>}`
  put('page.tsx',list)
  put('widget/page.tsx',counter+'\n'+list.replace('<section>','<section><aside><Count/></aside>'))
  put('shared/layout.tsx',counter+'\nexport default function Layout({children}){return <main><aside><Count/></aside>{children}</main>}')
  put('shared/page.tsx',list)
  put('hooks/page.tsx',"import {useState} from 'react'\n"+list.replace('return <section>','useState(0);return <section>'))
  put('unsafe/layout.tsx',"import {useState} from 'react'\nexport default function Layout({children}){useState(0);return <main>{children}</main>}")
  put('unsafe/page.tsx',list)
  put('form/page.tsx','export function action(){return {ok:true}}\n'+list)
  put('stream/page.tsx','export const stream=true\n'+list)
  put('simple/page.tsx',list.replace(/<ul>.*<\/ul>/,'<p>{data.items[0]}</p>'))
  for (const dev of [false,true]){
    const build=compiler(dir,join(dir,dev?'.bless/dev':'.bless/build'),dev)
    try {
      const manifest=await build.run()
      const selected=manifest.routes.filter(route=>route.lists)
      assert.deepEqual(selected.map(r=>r.pattern).sort(),dev?[]:['/','/shared','/widget'])
      for(const route of manifest.routes) assert(!Object.hasOwn(route.browser,'lists'))
    } finally { await build.dispose() }
  }
})
