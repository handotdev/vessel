import assert from 'node:assert/strict'
import test from 'node:test'
import { checkPayload } from './production/storefront/payload.mjs'

function sample(plain=false){
  const keys=['/cart','/search','/account','/catalog/[page]']
  const routes=Object.fromEntries(keys.map(key=>[key,plain?
    {mode:'html',widgets:[],paths:[],js:0,files:0}:
    {mode:'islands',widgets:['Counter'],paths:['/counter.js'],js:42,files:1}]))
  const transfer=Object.fromEntries(keys.map(key=>[key,
    {scripts:plain?0:1,js:plain?0:42,inline:plain?0:16,clicked:!plain}]))
  const apps={}
  for(const engine of ['blood','standalone'])for(const v of ['A','B']){
    apps[v+'-'+engine]=structuredClone({build:{sdk:v,build:v,engine,source:'same',routes},transfer})
  }
  return apps
}

test('a shared counter must reuse the same bundle on all pages',()=>{
  const apps=sample()
  checkPayload('layout',apps)
  for(const engine of ['blood','standalone'])apps['B-'+engine].build.routes['/search'].paths=['/other.js']
  checkPayload('page',apps)
  assert.throws(()=>checkPayload('layout',apps),/reusable counter/)
})

test('both servers keep native forms script-free and expose no serialized loader data',()=>{
  const plain=sample(true)
  checkPayload('plain',plain)
  assert.throws(()=>checkPayload('layout',plain))
  for(const engine of ['blood','standalone']){
    const changed=structuredClone(plain)
    changed['B-'+engine].transfer['/cart'].inline=1
    assert.throws(()=>checkPayload('plain',changed))
    for(const change of [
      a=>a.transfer['/account'].clicked=false,
      a=>a.transfer['/search'].inline=100,
      a=>a.build.routes['/search'].mode='full',
      a=>a.build.routes['/cart'].widgets.push('Unexpected'),
      a=>a.transfer['/cart'].scripts++,
      a=>a.build.source='other',
      a=>a.build.sdk='A',
      a=>delete a.transfer['/search']
    ]){
      const apps=sample()
      change(apps['B-'+engine])
      assert.throws(()=>checkPayload('page',apps))
    }
  }
})

test('a matching increase on both servers still fails the browser budget',()=>{
  const apps=sample()
  for(const engine of ['blood','standalone']){
    const app=apps['B-'+engine]
    app.transfer['/account'].js=app.build.routes['/account'].js=43
  }
  assert.throws(()=>checkPayload('layout',apps),/Initial payload increased/)
})
