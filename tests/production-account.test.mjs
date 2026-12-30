import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyAccountUpdates } from './production/audit.mjs'

for(const js of [false,true])test('old account tab must prove exactly when the first change committed, scripting '+js,()=>{
  const status=js?200:303
  const steps=[status,status,422,422,303].map((code,i)=>({
    browserPosts:4+i,accepted:5+i,forwarded:5+i,executions:5+i,commits:1,
    reply:{status:code,engine:'standalone',instance:'A-standalone'},
    attempts:[i?2:1,i>=2?1:0,1]
  }))
  const verify=list=>verifyAccountUpdates(list,'standalone',js)
  verify(steps)
  // The final totals in each copy still look correct. A duplicate write,
  // redirect to a different engine or missing first effect must fail earlier.
  for(const [i,change] of [
    [0,{browserPosts:3}],[0,{commits:0}],[0,{attempts:[1,0,0]}],[0,{forwarded:6}],
    [1,{executions:7}],[1,{accepted:5}],[1,{attempts:[1,0,1]}],
    [2,{reply:{...steps[2].reply,status:status}}],[3,{attempts:[2,2,1]}],
    [0,{reply:{...steps[0].reply,instance:'B-standalone'}}],
    [1,{reply:{...steps[1].reply,engine:'blood'}}],
    [4,{reply:{...steps[4].reply,status:200}}]
  ]){
    const changed=structuredClone(steps)
    Object.assign(changed[i],change)
    assert.throws(()=>verify(changed))
  }
  assert.throws(()=>verify(steps.slice(1)))
  assert.throws(()=>verify([...steps,steps.at(-1)]))
  assert.throws(()=>verifyAccountUpdates(steps,'standalone',!js))
})
