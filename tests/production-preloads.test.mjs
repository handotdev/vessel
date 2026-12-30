import assert from 'node:assert/strict'
import { test } from 'node:test'
import { savedAssets, verifyPreloads } from './production/preloads.mjs'

test('a rollback replacement must be a saved-page script with the same size in both builds',()=>{
  const shared='/_bless/c-1.js'
  const A={savedScripts:{[shared]:12,'/_bless/old.js':3}}
  const B={savedScripts:{[shared]:12,'/_bless/new.js':4}}
  assert.deepEqual([...savedAssets({A,B})],[[shared,12]])
  B.savedScripts[shared]=13
  assert.throws(()=>savedAssets({A,B}))
  A.savedScripts[shared]=B.savedScripts[shared]=0
  assert.throws(()=>savedAssets({A,B}))
})

test('an aborted prediction can overlap the rollback request, never its response or the next script',()=>{
  const path='/_bless/c-P726NWIC.js'
  const cases=[
    {method:'GET',path:'/saved',type:'fetch',page:'/records/after-rain',start:34500.790917,
      status:200,response:34502.357167,finished:34502.386083,replica:'A-standalone'},
    {method:'GET',path,type:'script',page:'/records/after-rain',start:34502.784417,
      failed:'NS_BINDING_ABORTED',stop:34504.120875},
    {method:'GET',path:'/saved',type:'document',page:'/records/after-rain',start:34503.765917,
      status:200,response:34505.231875,finished:34505.92775,replica:'A-standalone'},
    {method:'GET',path,type:'script',page:'/saved',start:34506,status:200,response:34507,finished:34508,
      replica:'assets',bytes:123}
  ]
  const assets=new Map([[path,123]])
  const verify=rows=>verifyPreloads(rows,assets,'A-standalone')
  const [proof]=verify(cases)
  assert.equal(proof.replacementMs,3.879)
  assert.equal(proof.overlap,true)
  assert.deepEqual(proof.events,cases)
  for(const [index,change] of [
    [0,{replica:'B-blood'}],[0,{finished:34504}],[0,{page:'/account'}],
    [1,{start:34504}],[1,{stop:34505.5}],[1,{stop:34501}],[1,{finished:34504}],
    [2,{response:undefined}],[2,{replica:'B-blood'}],[2,{page:'/'}],
    [3,{bytes:124}],[3,{replica:undefined}],[3,{start:34504}],[3,{response:34509}]
  ]){
    const clone=structuredClone(cases)
    Object.assign(clone[index],change)
    assert.throws(()=>verify(clone))
  }
  assert.throws(()=>verify(cases.slice(0,3)))
})

test('only a cancelled speculative GET followed by the same successful script is reconciled',()=>{
  const assets=new Map([['/_bless/c-123.js',123]])
  const get={method:'GET',path:'/saved',status:200,page:'/records/after-rain',replica:'A-blood'}
  const script={type:'script',method:'GET',path:'/_bless/c-123.js'}
  const records=[
    {...get,type:'fetch',start:1,response:2,finished:4},
    {...script,page:'/records/after-rain',start:3,stop:5,failed:'NS_BINDING_ABORTED'},
    {...get,type:'document',start:6,response:6.5,finished:7},
    {...script,page:'/saved',start:8,status:200,response:8.5,finished:9,replica:'assets',bytes:123}
  ]
  assert.equal(verifyPreloads(records,assets,'A-blood')[0].replacementMs,4)
  assert.equal(verifyPreloads(records,assets,'A-blood')[0].overlap,false)
  assert.deepEqual(verifyPreloads([],assets),[])
  for(const [index,change] of [
    [0,{status:404}],[0,{response:7}],[1,{failed:'network error'}],[1,{type:'image'}],
    [1,{method:'POST'}],[1,{stop:8}],[2,{status:502}],[2,{type:'fetch'}],
    [3,{path:'/_bless/c-other.js'}],[3,{status:404}],[3,{finished:undefined}],[3,{start:2}]
  ]){
    const copy=structuredClone(records)
    Object.assign(copy[index],change)
    assert.throws(()=>verifyPreloads(copy,assets,'A-blood'))
  }
  assert.throws(()=>verifyPreloads(records,new Map(),'A-blood'))
  assert.throws(()=>verifyPreloads([...records,records[1]],assets,'A-blood'))
})
