import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'
import { createElement as h } from 'react'
import { renderToString as render } from 'react-dom/server'
import { renderToString as edge } from 'react-dom/server.edge'
import { compiler } from '../packages/blessjs/src/build.mjs'
import { parsePage } from '../packages/blessjs/src/split.mjs'
import { staticView } from '../packages/blessjs/src/static-view.mjs'
import { listPlan } from '../packages/blessjs/src/list-plan.mjs'
import { compactLists, renderListPlan } from '../packages/blessjs/src/list-view.mjs'
import { renderWidgets } from '../packages/blessjs/src/widget-server.mjs'
import { root, text } from './support.mjs'

const head = 'export function load(){return {entries:[]}}\n'
const page = `export default function Library({data}) {
  return <section><h1>Library</h1>
    <ul className="list">
      {data.entries.map(row=><li key={row.id} data-id={row.id}>
        <strong aria-label={row.name}>{row.name}</strong><time>{row.year}</time>
        <b>Fee {(row.rate / 100).toFixed(2)}</b>
      </li>)}
    </ul>
  </section>
}`
function compileView(source) {
  const file = parsePage(source,'page.tsx')
  return staticView(file,false,{loader:true}) && listPlan(file,source)
}

test('a fixed row shape never extends the set of allowed JSX expressions',()=>{
  assert(compileView(page))
  const cases = [
    ['<strong','<strong onClick={row.id}'],['<strong','<strong ref={row.name}'],
    ['<strong','<strong style={{}}'],['<li key','<li {...row} key'],['<li key','<li className={null} key'],
    ['<strong','<strong tabIndex={row.id}'],['<strong','<strong data-vessel-root="1"'],
    ['<time>{row.year}</time>','<a href={row.name}>{row.year}</a>'],
    ['<time>{row.year}</time>','<img src={row.name} />'],
    ['<time>{row.year}</time>','<title>{row.name}</title>'],
    ['<time>{row.year}</time>','<em>{row.name}{row.year.toString()}</em>'],
    ['<time>{row.year}</time>','<input defaultValue={row.name}/>'],
    ['<time>{row.year}</time>','<span>{row.name} suffix &lt;</span>'],
    ['<time>{row.year}</time>','<span>{row.constructor}</span>'],
    ['<time>{row.year}</time>','<span>{row["year"]}</span>'],
    ['<time>{row.year}</time>','<span>{row.value.year}</span>'],
    ['<time>{row.year}</time>','<span>{row.year.toLocaleString()}</span>'],
    ['<time>{row.year}</time>','<span>{row.name && row.year}</span>'],
    ['<time>{row.year}</time>','<span>{data.entries.map(other=><b>{other.id}</b>)}</span>'],
    ['<time>{row.year}</time>','<span data-x={row.name} data-x={row.year}/>'],
    ['<h1>Library</h1>','<h1>{data.title.text}</h1>'],['<h1>Library</h1>','<h1>&lt;Layout&gt;</h1>'],
    ['<h1>Library</h1>','<h1>&#10;</h1>'],['<section>','<section className="heading">'],
    ['<ul className="list">','<ul className="list">before'],
    ['row.rate / 100','row.rate / 0'],['row.rate / 100','row.rate / row.id'],
    ['.toFixed(2)','.toFixed(101)'],['.toFixed(2)','.toFixed(row.year)'],
    ['data.entries.map','data.entries.filter(Boolean).map'],['data.entries.map','data.rows.entries.map'],
    ['row=>','async row=>'],['return <section>', 'const x=data.entries;return <section>'],
    ['key={row.id}', 'key={row.name+row.year}'],['data-id={row.id}','data-id={row.name.trim()}']
  ]
  for(const [before,after] of cases){
    const source=page.replace(before,after)
    assert.notEqual(source,page)
    assert(!compileView(source),source)
  }
})

const row = (value,i=0)=>({id:i,name:value,year:value,rate:i+345})
const data = {entries:[0,1,2,3].map(i=>row('book',i))}
test('empty, short or unexpected row values return control to the same page',()=>{
  const plan = compileView(page)
  assert(renderListPlan(plan,data))
  for(const value of [null,undefined,{},'str',[],{entries:null},{entries:'a string'},
    {entries:data.entries.slice(0,3)},{entries:{0:data.entries[0],length:4}}])
    assert.equal(renderListPlan(plan,value),undefined)
  for(const tail of [null,false,23,'value',[],{},row(null),row(true),row(['value']),row({value:1}),
      {...row(1),rate:'345'},{...row(1),id:null},{...row(1),year:undefined}])
    assert.equal(renderListPlan(plan,{entries:[...data.entries,tail]}),undefined)
  // A key can be used without being present in the DOM.
  const keyOnly=compileView(page.replace(' data-id={row.id}',''))
  assert(keyOnly && !keyOnly.fields.some(f=>f.key==='id'))
  assert.equal(renderListPlan(keyOnly,{entries:[...data.entries,{...row(1),id:{}}]}),undefined)
  assert.equal(renderListPlan(plan,{entries:[...data.entries,{...row('test'),rate:null}]}),undefined)
})

test('a standalone page without list plans drops the list guards',()=>{
  const {outputFiles}=buildSync({
    stdin:{contents:"export { pageTree } from './tree.mjs'",resolveDir:join(root,'packages/blessjs/src')},
    bundle:true,write:false,format:'esm',packages:'external',minify:true
  })
  assert.doesNotMatch(outputFiles[0].text,/Array\.prototype\.map|Number\.prototype\.toFixed/)
})

test('late loading cannot mistake changed built-ins for the original list operations',async()=>{
  const plan=compileView(page)
  for(const [proto,key] of [[Array.prototype,'map'],[Number.prototype,'toFixed']]){
    const original=proto[key]
    let view
    try {
      proto[key]=function(...args){return Reflect.apply(original,this,args)}
      view=await import('../packages/blessjs/src/list-view.mjs?late-'+key)
      assert.equal(view.renderListPlan(plan,data,true),undefined,key)
    } finally {
      proto[key]=original
    }
    assert.equal(typeof view.renderListPlan(plan,data,true),'string')
  }
})

const title=page.replace('<h1>Library</h1>','<h1>{data.title}</h1>')
const personal=title.replace('<ul className="list">','<h2>{data.label} #{data.count}</h2><ul className="list">')
  .replace('</section>','<footer>{data.count}{data.label} total</footer></section>')

test('text around a list comes only from this single render of checked loader data',()=>{
  const fixed=compileView(page)
  assert(!Object.hasOwn(fixed,'leading')&&!Object.hasOwn(fixed,'trailing'))
  const heading=compileView(title)
  assert(heading)
  assert.equal(renderListPlan(heading,data),undefined)
  assert.equal(renderListPlan(heading,{...data,title:null}),undefined)
  const plan=JSON.parse(JSON.stringify(compileView(personal)))
  const initial=JSON.stringify(plan)
  for(const label of ['shelf-a','shelf-b',0,'"<script>text</script>',-1,'shelf-a']){
    const input={...data,title:'Name '+label,label,count:0}
    const html=renderListPlan(plan,input,true)
    assert.equal(typeof html,'string')
    assert(html.includes(render(h('h2',null,label,' #',0))))
    assert(html.includes(edge(h('footer',null,0,label,' total'))))
    assert(!html.includes('<script>'))
    assert.equal(JSON.stringify(plan),initial)
  }
  const ok={...data,title:'',label:'caption',count:1}
  assert(renderListPlan(plan,ok,true).includes('<h1></h1>'))
  const headings=Object.create({get title(){throw Error('inherited field')}})
  Object.assign(headings,data,{label:'name',count:1})
  assert.equal(renderListPlan(plan,headings,true),undefined)
  for(const key of ['title','label','count']){
    for(const unexpected of [undefined,null,false,true,{},[],['name']]){
      for(const root of [false,true])assert.equal(renderListPlan(plan,{...ok,[key]:unexpected},root),undefined)
    }
  }
  for(const key of ['label','count'])assert.equal(renderListPlan(plan,{...ok,[key]:''},true),undefined)
  const trailingOnly=compileView(page.replace('</section>','<p>{data.total}</p></section>'))
  assert(trailingOnly)
  assert(renderListPlan(trailingOnly,{...data,total:0},true).includes('<p>0</p>'))
  assert.equal(renderListPlan(trailingOnly,data,true),undefined)
})

test('a complete document keeps short lists on the checked path and layouts keep the original page',()=>{
  const plan=compileView(personal)
  const reader={title:'Ada & Lee',label:'"new"',count:0}
  for(let count=0;count<4;count++){
    const input={...reader,count,entries:Array.from({length:count},(_,i)=>row('LP <'+i+'>',i))}
    assert.equal(renderListPlan(plan,input),undefined)
    assert.equal(typeof renderListPlan(plan,input,true),'string')
    assert.equal(renderListPlan(plan,{...input,label:''},true),undefined)
    if(count){
      const bad=[...input.entries.slice(0,-1),row(null)]
      assert.equal(renderListPlan(plan,{...input,entries:bad},true),undefined)
    }
  }
})

test('the extra text slots stay bounded and do not accept arbitrary page expressions',()=>{
  const slots=n=>'<p>{data.title}</p>'.repeat(n)
  const source=n=>page.replace('<h1>Library</h1>',slots(16)).replace('</section>',slots(n)+'</section>')
  assert(compileView(source(16)))
  assert(!compileView(source(17)))
  for(const bad of ['{data.title.name}','{data["title"]}','{data.title?.text}','{data.title ?? "book"}',
    '{data.title.toString()}','{data.value.toFixed(2)}','{data.entries.length}','{data.constructor}',
    '{data.title && data.name}','{data.title + "suffix"}','{data.title}{data.entries.map(r=><span>{r.name}</span>)}']){
    assert(!compileView(title.replace('{data.title}',bad)),bad)
    assert(!compileView(title.replace('</section>','<p>'+bad+'</p></section>')),bad)
  }
  assert(!compileView(title.replace('<h1>','<h1 title={data.title}>')))
  assert(!compileView(title.replace('<h1>','<h1 data-id={data.title}>')))
  assert(!compileView(title.replace('>{row.name}</strong>','>{data.label}</strong>')))
})

const mixed=page.replace('<time>{row.year}</time>',
  '<time>{row.year} · {row.name}</time><em>{row.name}{row.year}</em><span>{row.name} suffix</span>')

test('a complete list document matches React through the last row and rejects late fallbacks',()=>{
  const plan = compileView('export default function Page({data}) {return <ol>{data.entries.map(row=>' +
    '<li key={row.id} title={row.name}>{row.id} · {row.name}</li>)}</ol>}')
  assert(plan)
  const entries=Array.from({length:1024},(_,i)=>({id:i+1,name:'Twin & "Night" '+i}))
  entries.at(-1).name = '</li><script>bad()</script> 🌒'
  const document = renderListPlan(plan,{entries},true)
  assert.equal(typeof document,'string')
  const tree = h('div',{id:'bless'},h('ol',null,entries.map(({id,name})=>
    h('li',{key:id,title:name},id,' · ',name))))
  for(const renderer of [render,edge])assert.equal(document,renderer(tree))
  assert(!document.includes('<script>'))
  entries.at(-1).name = ''
  assert.equal(renderListPlan(plan,{entries},true),undefined)
})

test('a missing text neighbor leaves the placement of separators to React',()=>{
  const forms=[
    ['{row.name}{row.year}', ['name','year']],
    ['{row.name} suffix', ['name']],
    ['prefix {row.year}', ['year']],
    ['{row.year} · {row.name}', ['year','name']],
    ['{row.year}{row.name}{row.id}', ['year','name','id']]
  ]
  for(const [markup,names] of forms){
    const plan=compileView(page.replace('{row.year}',markup))
    assert(plan,markup)
    const entries=[...data.entries,{...row('book',5),year:0}]
    assert(renderListPlan(plan,{entries}),markup)
    for(const key of names){
      const last={...entries.at(-1),[key]:''}
      assert.equal(renderListPlan(plan,{entries:[...data.entries,last]}),undefined,markup+' '+key)
    }
  }
})

test('the packed shape matches real compiled JSX on both React server builds',async t=>{
  mkdirSync(join(root,'.work'),{recursive:true})
  const dir=mkdtempSync(join(root,'.work/list-plan-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  writeFileSync(join(dir,'tsconfig.json'),text('tests/fixture/tsconfig.json'))
  function put(file,source) {
    const path=join(dir,'app',file)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,source)
  }
  put('page.tsx',head+page)
  put('mixed/page.tsx',head+mixed)
  put('personal/page.tsx',head+personal)
  put('shared/personal/page.tsx',head+personal)
  put('changed/page.tsx',head.replace('return','Library=()=> <h1>Changed</h1>;return')+personal)
  put('submit/page.tsx','export function action(){return {ok:true}}\n'+head+personal)
  const counter="import {useState} from 'react'\nfunction Counter(){const [n]=useState(0);return <button>{n}</button>}\n"
  put('shared/layout.tsx',counter+'export default function Layout({children}){return <main><aside><Counter/></aside>{children}</main>}')
  put('shared/page.tsx',head+page)
  put('island/page.tsx',counter+head+page.replace('<section>','<section><aside><Counter/></aside>'))
  put('action/page.tsx','export function action(){return {ok:true}}\n'+head+page)
  put('stream/page.tsx','export const stream=true\n'+head+page)
  put('mutable/page.tsx',head.replace('return','Library=()=> <h1>Changed</h1>;return')+page)
  put('hook/page.tsx',counter+head+page.replace('return <section>','useState(0);return <section>'))
  put('pragma/page.tsx','/** @jsxImportSource react */\n'+head+page)
  for (const dev of [true,false]) {
    const out=join(dir,dev?'.bless/dev':'.bless/build')
    const build=compiler(dir,out,dev)
    try {
      const {routes}=await build.run()
      const selected=routes.filter(route=>route.listPlan)
      assert.deepEqual(selected.map(route=>route.pattern).sort(),dev?[]:['/','/mixed','/personal','/shared','/shared/personal'])
      for (const route of routes)assert(!Object.hasOwn(route.browser,'listPlan'))
      if(dev)continue
      const values=[-1,0,1e-7,0.1234,1e25,'','\r\n\u0000','🍋','\udfff','\ud800','&lt;','a "quote"',
        "a 'quote'",'<!-- -->','</strong><script>bad()</script>','\u2028\u2029','<tag>&more']
      for (const route of selected){
        const modules=await Promise.all(route.server.map(f=>import(pathToFileURL(join(out,f)).href)))
        const plan=JSON.parse(JSON.stringify(route.listPlan))
        for(let count=0;count<4;count++){
          const data={title:'"Shelf" & more',label:'<A>',count,
            entries:Array.from({length:count},(_,i)=>row('雪 & '+i,i))}
          assert.equal(renderListPlan(plan,data),undefined)
          if(!route.pattern.startsWith('/shared')){
            const tree=h('div',{id:'bless'},h(modules[0].default,{data}))
            for(const renderString of [render,edge])
              assert.equal(renderListPlan(plan,data,true),renderString(tree))
          }
        }
        for (const renderString of [render,edge])for(const a of values)for(const b of values){
          const data={title:a,label:b,count:0,entries:[row(a,1),row(b,2),{...row(a),id:b,rate:-0.25},{...row(b),id:a,rate:1.5e24}]}
          const view=renderListPlan(plan,data)
          if(route.pattern.endsWith('/personal')&&b===''){
            assert.equal(view,undefined)
            assert.equal(renderListPlan(plan,data,true),undefined)
            continue
          }
          if(route.pattern==='/mixed'&&(a===''||b==='')){
            assert.equal(view,undefined)
            assert.equal(renderListPlan(plan,data,true),undefined)
            const original=modules[0].default({data})
            assert.equal(renderString(compactLists(original)),renderString(original))
            continue
          }
          assert(view)
          if (!route.pattern.startsWith('/shared')) {
            const html=renderString(view)
            assert.equal(html,renderString(h(modules[0].default,{data})))
            const expected=renderString(h('div',{id:'bless'},h(modules[0].default,{data})))
            assert.equal(renderListPlan(plan,data,true),expected)
            assert(!html.includes('<script>'))
          } else {
            const run=prepared=>renderWidgets(modules,data,undefined,1,renderString,route.widgetLayers,compactLists,prepared)
            assert.deepEqual(run(view),run())
          }
        }
      }
    } finally {await build.dispose()}
  }
})
