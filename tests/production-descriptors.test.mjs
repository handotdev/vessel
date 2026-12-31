import assert from 'node:assert/strict'
import test from 'node:test'
import { publicDescriptors } from './production/audit.mjs'

// Keep the parent first in the process sample, even if a child has a lower PID.
function visit(sockets=8,links=3){
  const sample=(l,r)=>({pids:[7,19],fds:l+r,byProcess:[[19,l],[7,r]]})
  return {before:sample(8,17),after:sample(6+sockets+links,16+links),
    retention:{connections:{used:0,free:sockets},retained:sample(6,16)}}
}

test('separate proxied reads from the connections that also reached the renderer',()=>{
  const rows=[visit(4,0),visit(),visit(32,32)]
  const before=JSON.stringify(rows)
  assert.deepEqual(publicDescriptors(rows),{sockets:8,listener:17,renderer:19,
    idleListener:6,idleRenderer:16,fits:3})
  assert.equal(JSON.stringify(rows),before)
  const [first]=rows
  for(const sample of [first.before,first.after,first.retention.retained]){
    const child=sample.byProcess[1]
    child[1]-=2
    sample.pids.push(29)
    sample.byProcess.push([29,2])
  }
  assert.equal(publicDescriptors([first]).fits,1)
})

test('unexplained descriptors stay visible even when a simpler explanation fits the total',()=>{
  const a=visit(),b=visit(3,4)
  // Move two descriptors to the listener while keeping the total unchanged.
  a.after.byProcess[0][1]+=2
  a.after.byProcess[1][1]-=2
  const before=JSON.stringify([a,b])
  const counts=publicDescriptors([a,b])
  assert.equal(counts.fits,0)
  assert.equal(counts.sockets,5.5)
  assert.equal(counts.renderer,18.5)
  assert.equal(JSON.stringify([a,b]),before)
})

test('preserve old samples without estimating their missing split',()=>{
  const legacy=visit()
  for(const phase of [legacy.before,legacy.after,legacy.retention.retained])delete phase.byProcess
  assert.equal(publicDescriptors([legacy]),undefined)
  assert.throws(()=>publicDescriptors([legacy,visit()]),/Missing process/)
})

test('reject partial samples, changed listener identity and inconsistent totals',()=>{
  for(const change of [
    r=>delete r.after.byProcess, r=>r.before.byProcess.splice(1),
    r=>r.before.byProcess[1][1]=null, r=>r.after.byProcess[0][1]+=0.5,
    r=>r.after.byProcess[0][0]=0, r=>r.after.byProcess[0][0]=7,
    r=>r.retention.retained.byProcess[0][0]=12, r=>r.after.byProcess.reverse(),
    r=>r.after.fds++, r=>r.retention.retained.fds--,
    r=>r.retention.connections.used=1, r=>r.retention.connections.free=-1
  ]){
    const row=visit()
    change(row)
    assert.throws(()=>publicDescriptors([row]),assert.AssertionError)
  }
})
