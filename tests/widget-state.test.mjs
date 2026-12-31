import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { renderWidgets } from '../packages/blessjs/src/widget-server.mjs'

test('a prop-free control keeps the exact state format, including after a prop change', () => {
  function Counter() {
    return createElement('button',null,'Save')
  }
  function page(...items) {
    const view = items.map((props,index) =>
      createElement('aside',{key:index},createElement(Counter,props)))
    const modules = [{ default:()=>createElement('main',null,...view) }]
    return renderWidgets(modules,{},undefined,items.length,renderToString)
  }
  const empty = page({})
  assert.equal(empty.state,'{"islands":[[]]}')
  assert.match(empty.markup,/<aside data-vessel-root="0"><button>Save<\/button><\/aside>/)
  assert.deepEqual(JSON.parse(page({n:undefined}).state),{islands:[[['n']]]})
  assert.deepEqual(JSON.parse(page({n:null}).state),{islands:[[['n',null]]]})
  assert.deepEqual(JSON.parse(page({},{n:0},{}).state),{islands:[[],[['n',0]],[]]})
  assert.deepEqual(JSON.parse(page({name:'é',items:[true,false]}).state),
    {islands:[[['name','é'],['items',[true,false]]]]})
  const cycle = {}
  cycle.self = cycle
  assert.throws(()=>page({value:cycle}),/cycle/)
  assert.throws(()=>page({n:NaN}),/non-JSON number/)
  assert.deepEqual(page({}),empty)
})
