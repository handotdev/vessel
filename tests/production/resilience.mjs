// The release gate and an operator returning a hardware result must verify
// the same failures, restarts and write counts without replaying requests.
import assert from 'node:assert/strict'
import { engines, timings } from './audit.mjs'
import { round } from './measure.mjs'

// Recheck every cold first-save loss on the exact packages used for
// the other failure cases. Native kit runs have no browser automation.
export function verifyFirst(rows,limits,browser=false){
  assert.equal(limits.length,2)
  const total={cases:rows.length,requests:0,probes:0,posts:0,effects:0,committedBeforeLoss:0,
    explicitResubmissions:0,clientBlocked:0,capacityRequests:0,capacityProbes:0,capacityPosts:0,
    statuses:{},maxReplacementMs:0}
  for(const a of engines){
    const b=engines.find(value=>value!==a)
    const row=limits.find(item=>item.engines.join('/')===a+'/'+b)
    assert.ok(row)
    assert.deepEqual(row.rolledBack,[1,0,0,0])
    assert.deepEqual(row.duplicated,[0,1,1,1])
    assert.deepEqual([row.full,row.retained],[16384,16321])
    const {lastSlot}=row
    assert.deepEqual([lastSlot.before,lastSlot.after],[16383,16384])
    assert.deepEqual(lastSlot.pending,[1,1])
    assert.deepEqual([...lastSlot.status].sort(),[200,503])
    assert.deepEqual(row.writers,['A-'+a,'B-'+b])
    assert.equal(row.readinessRequests,2)
    const p=row.proxy
    assert.deepEqual(p.statuses,{200:14,303:4,401:1,409:4,500:1,503:2})
    assert.deepEqual([row.posts,p.posts,p.forwardedPosts,row.executions],[10,10,10,10])
    assert.deepEqual([p.requests,p.completed,p.forwarded,p.failed,p.wrongEngine,p.incomplete],[26,26,26,0,0,0])
    assert.deepEqual(p.routed,{['A-'+a]:12,['B-'+b]:14})
    assert.deepEqual(p.engines,p.routed)
    total.capacityRequests+=p.requests
    total.capacityProbes+=row.readinessRequests
    total.capacityPosts+=row.posts
  }
  assert.equal(rows.length,browser?16:8)
  for(const a of engines)for(const b of engines)for(const phase of ['before','after'])for(const js of browser?[true,false]:[null]){
    const row=rows.find(r=>r.engines.join('/')===a+'/'+b&&r.js===js&&r.phase===phase)
    assert.ok(row,'Missing first-save case '+[a,b,phase,js].join('/'))
    const {proxy:p}=row
    const durable=Number(phase==='after'),posts=2-durable
    assert.deepEqual([row.hadCookie,row.during,row.committed,row.visible],[true,durable,durable,durable])
    assert.deepEqual([row.firstSaves,row.picks,row.effects],[1,1,1])
    assert.deepEqual([row.posts,p.posts,p.forwardedPosts,row.executions],[posts,posts,posts,posts])
    assert.equal(row.readinessRequests,3)
    assert.ok(row.replacementMs>0&&Number.isFinite(row.replacementMs))
    assert.ok(Number.isSafeInteger(row.blockedScripts)&&row.blockedScripts>=0)
    if(js!==false)assert.equal(row.blockedScripts,0)
    const lost=b==='standalone'?1:0
    assert.deepEqual(row.notice,{by:lost?'gateway':'blood',replica:'B-'+b,
      mime:js?'application/json':'text/html',cache:'no-store',vary:'accept'})
    const expected=[{path:'/',status:502,http:2,upstream:lost?undefined:{instance:'B-'+b,engine:b}}]
    if(!durable)expected.push({path:'/',status:js?200:303,http:2,upstream:{instance:'A-'+a,engine:a}})
    assert.deepEqual(row.observed.map(r=>({...r,upstream:r.upstream})),expected)
    assert.equal(row.http2,p.requests)
    assert.equal(p.requests,p.forwarded+p.assets)
    assert.equal(p.completed,p.requests)
    assert.deepEqual([p.failed,p.wrongEngine,p.incomplete,p.statuses[502]],[lost,0,0,1])
    assert.equal(p.statuses[404]??0,row.icons)
    assert.equal(p.statuses[303]??0,Number(!js&&!durable))
    assert.ok(Object.entries(p.statuses).every(([code,n])=>
      ['200','303','304','404','502'].includes(code)&&Number.isSafeInteger(n)&&n>0))
    assert.equal(Object.values(p.statuses).reduce((n,c)=>n+c,0),p.requests)
    const A='A-'+a,B='B-'+b
    assert.ok(p.routed[A]>=7&&p.routed[B]>=5)
    assert.equal(p.routed[A]+p.routed[B],p.forwarded)
    assert.deepEqual(p.engines,{[A]:p.routed[A],[B]:p.routed[B]-lost})
    total.requests+=p.requests
    total.probes+=row.readinessRequests
    total.posts+=posts
    total.effects+=row.effects
    total.committedBeforeLoss+=durable
    total.explicitResubmissions+=posts-1
    total.clientBlocked+=row.blockedScripts
    total.maxReplacementMs=Math.max(total.maxReplacementMs,round(row.replacementMs))
    for(const [key,n] of Object.entries(p.statuses))total.statuses[key]=(total.statuses[key]??0)+n
  }
  return total
}

export function verifyHeld(rows){
  assert.deepEqual(rows.map(r=>r.engine),engines)
  for(const {engine,readinessRequests,finished,checks:c,timing:t} of rows){
    assert.equal(readinessRequests,1)
    timings(t,{rate:12,limit:6,mix:'shop',users:2},.5)
    timings(c.opening,{rate:12,limit:6},2/12)
    assert.deepEqual([...finished].sort(),[0,1,2,3,4,5])
    assert.deepEqual(finished.filter(n=>n%2===0),[0,2,4])
    assert.deepEqual(finished.filter(n=>n%2===1),[1,3,5])
    assert.ok(finished.indexOf(1)<finished.indexOf(0))
    assert.equal(t.sessionWait.count,2)
    assert.ok(t.sessionWait.maxMs>0)
    assert.deepEqual(t.statuses,{200:5,303:1})
    assert.deepEqual(c.counts,{shopForm:1,detail:1,accountData:1,enhancedForm:1,saved:1,identity:1})
    assert.deepEqual([c.verified,c.setup,c.submitted,c.forwarded,c.executions,c.journal,c.shopEffects],[6,2,2,2,2,1,1])
    const p=c.proxy
    assert.deepEqual([p.requests,p.completed,p.posts,p.forwardedPosts,p.failed,p.incomplete,p.wrongEngine],[8,8,2,2,0,0,0])
    assert.deepEqual(p.routed,{['B-'+engine]:8})
    assert.deepEqual(p.engines,p.routed)
    assert.deepEqual(p.statuses,{200:7,303:1})
  }
  return rows.map(({engine,finished,timing,checks})=>({engine,finished,requests:checks.proxy.requests,
    posts:checks.submitted,effects:checks.journal+checks.shopEffects,wait:timing.sessionWait}))
}

export function verifyResilience(report){
  const {faults,operator}=report
  assert.equal(faults.length,2)
  assert.equal(operator.length,2)
  const faultResults={}
  for(const engine of engines){
    const f=faults.find(row=>row.engine===engine),o=operator.find(row=>row.engine===engine)
    assert.equal(f.readinessRequests,engine==='blood'?3:5)
    assert.equal(o.readinessRequests,4)
    assert.ok(f.barriers.every(b=>b.elapsedMs>0&&b.recoveryMs>0))
    assert.deepEqual([f.clientPosts,f.proxy.posts,f.proxy.forwardedPosts,f.executions,f.attempts,f.effects],[14,14,14,13,10,5])
    assert.deepEqual(f.barriers.map(b=>[b.phase,b.status,b.durable]),[['before',502,false],['after',502,true],['drain',200,true]])
    assert.deepEqual(f.proxy.statuses,{200:26,303:1,401:3,403:1,422:3,500:1,502:2})
    assert.equal(f.proxy.incomplete,1)
    assert.equal(f.proxy.wrongEngine,0)
    assert.equal(f.proxy.requests,38)
    assert.equal(f.proxy.completed,37)
    // Blood's supervisor turns a renderer exit into an upstream 502.
    // Losing the entire V8 process leaves the proxy to generate that 502.
    assert.equal(f.proxy.failed,engine==='standalone'?2:0)
    assert.deepEqual(f.proxy.routed,{['A-'+engine]:22,['B-'+engine]:16})
    assert.deepEqual(f.proxy.engines,{['A-'+engine]:22,['B-'+engine]:16-f.proxy.failed})
    assert.deepEqual([f.cancelled,f.ambiguous,f.reconciledCommitted],[1,2,1])
    assert.equal(f.recoveryChecks.filter(value=>value===200).length,engine==='blood'?2:0)
    assert.equal(o.mismatchedManifestRejected,true)
    assert.equal(o.maintenance,503)
    assert.equal(o.recoveredSessions,2)
    assert.equal(o.recoveredPending,1)
    assert.equal(o.firstSaves,3)
    assert.deepEqual(o.restoredRevisions,[1,1])
    assert.deepEqual(o.resumedRevisions,[2,1])
    assert.equal(o.submitted,6)
    assert.equal(o.actions,6)
    assert.deepEqual(o.proxy.statuses,{200:27,303:3,503:1})
    assert.deepEqual([o.proxy.requests,o.proxy.completed,o.proxy.forwarded,o.proxy.failed,o.proxy.posts],[31,31,30,0,6])
    assert.equal(o.proxy.wrongEngine,0)
    assert.equal(o.proxy.forwardedPosts,6)
    assert.equal(o.proxy.incomplete,0)
    faultResults[engine]={statuses:f.proxy.statuses,cancellations:f.proxy.incomplete,
      recoveryProbes:f.recoveryChecks,barriers:f.barriers.map(b=>({...b,elapsedMs:round(b.elapsedMs),recoveryMs:round(b.recoveryMs)})),
      backup:o.resumedRevisions,operatorPosts:o.actions,operatorRequests:o.proxy.requests,
      readyProbes:f.readinessRequests+o.readinessRequests}
  }
  const concurrency={}
  assert.equal(report.races.length,4)
  for(const a of engines)for(const b of engines){
    const r=report.races.find(row=>row.engines[0]===a&&row.engines[1]===b)
    const p=r.proxy
    assert.deepEqual([r.readinessRequests,r.submissions,r.executions,r.attempts,r.effects,r.cancelledCommitted],[2,11,11,7,4,1])
    assert.deepEqual(r.finalRevisions,[3,1])
    assert.deepEqual([p.posts,p.forwardedPosts,p.requests,p.forwarded,p.completed,p.incomplete,p.failed,p.wrongEngine],[11,11,15,15,14,1,0,0])
    assert.deepEqual(p.statuses,{200:8,409:4,422:2})
    assert.deepEqual(p.routed,{['A-'+a]:6,['B-'+b]:9})
    assert.deepEqual(p.engines,{['A-'+a]:6,['B-'+b]:8})
    assert.ok(p.peak>=2)
    concurrency[a+'-'+b]={probes:r.readinessRequests,requests:p.requests,effects:r.effects,executions:r.executions,
      cancelledCommitted:r.cancelledCommitted,peak:p.peak,statuses:p.statuses}
  }
  return {faultResults,concurrency}
}
