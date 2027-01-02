import assert from 'node:assert/strict'
import test from 'node:test'
import { reconcile } from './production/nginx.mjs'

const addresses={A:'192.0.2.2',B:'192.0.2.3'}
function fixture(phase){
  const calls=[]
  function read(key){
    for(let i=0;i<9;i++)calls.push(['GET',200,key])
    calls.push(['GET',200,'-'])
  }
  const form=(key,...statuses)=>calls.push(...statuses.map(status=>['POST',status,key]))
  calls.push(['GET',421,'-'])
  read('A')
  calls.push(['GET',200,'A'])
  read('B')
  form('B',401,409,303)
  read('B')
  form('B',502)
  read('A')
  if(phase==='before')form('A',303)
  form('A',200,422)
  read('A')
  return calls
}

function log(rows){
  return rows.map(([method,status,upstream])=>['31',method,status,
    ...(upstream==='-'?['-','-']:[addresses[upstream]+':3000',status])].join(' ')).join('\n')+'\n'
}

for(const phase of ['before','after']){
  test('nginx sees exactly the client submissions when the executable stops '+phase+' commit',()=>{
    const calls=fixture(phase)
    const trace=log(calls)
    const check=(rows=calls,output=trace)=>reconcile(rows,output,addresses,1,phase)
    const counts=check()
    assert.equal(counts.requests,calls.length)
    assert.equal(counts.assets,5)
    assert.equal(counts.forwardedPosts,phase==='before'?7:6)
    assert.throws(()=>check(calls,trace.replace('31 GET','32 GET')))
    assert.throws(()=>check(calls,trace.replace('31 POST 502','31 POST 200')))
    assert.throws(()=>check(calls,trace.replace('31 POST 502','31 POST 502 192.0.2.2:3000,')))
    assert.throws(()=>check(calls,trace.replace(/31 POST 303 [^\n]+\n/,'$&$&')))
    assert.throws(()=>check(calls,trace.replace(/31 POST 502 [^\n]+\n/,'')))
    assert.throws(()=>check(fixture(phase==='before'?'after':'before')))
    // Even matching client and proxy records cannot hide incorrect routing,
    // extra submissions, a failed read or a fabricated asset response.
    for(const mutate of [
      rows=>{rows.push(['POST',303,'A'])},
      rows=>{rows[1][1]=500},
      rows=>{[rows[1],rows[12]]=[rows[12],rows[1]]},
      rows=>{[rows[1],rows[10]]=[rows[10],rows[1]]}
    ]){
      const changed=structuredClone(calls)
      mutate(changed)
      assert.throws(()=>check(changed,log(changed)))
    }
  })
}
