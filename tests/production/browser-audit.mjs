// Use the same accounting for the browser matrix and the supplementary
// live executable drill. Only the latter drops a reply on purpose.
import assert from 'node:assert/strict'
import { engines, verifyAccountUpdates } from './audit.mjs'
import { savedAssets, verifyPreloads } from './preloads.mjs'

const browsers=['chrome','firefox','webkit']
const positive=n=>Number.isSafeInteger(n)&&n>0
const sum=counts=>Object.values(counts).reduce((n,count)=>n+count,0)

function verifyCase(row,browser,builds,{live=false,lost=false}={}){
  const {proxy:p}=row
  const missing=Number(lost)
  assert.ok(!lost||live)
  assert.equal(typeof row.js,'boolean')
  if(live)assert.deepEqual(row.engines,['blood','standalone'])
  assert.ok(Array.isArray(row.engines)&&row.engines.length===2&&row.engines.every(e=>engines.includes(e)))
  assert.equal(row.writerLostBeforeBrowserAck,true)
  assert.equal(row.lostBeforeHeaders,lost)
  assert.deepEqual([row.shopSessions,row.preparedSessions,row.firstSaves,row.committedRevisions],[2,2,2,1])
  assert.deepEqual(row.writes,['/','/records/after-rain','/saved',...Array(5).fill('/account')])
  verifyAccountUpdates(row.accountUpdates,row.engines[0],row.js)
  assert.deepEqual(row.expectedErrors,[...(lost?[[502,'/']]:[]),[401,'/account'],[422,'/account'],[422,'/account']])
  assert.deepEqual([row.executions,p.posts,p.forwardedPosts],[9,9,9])
  assert.deepEqual([p.wrongEngine,p.failed,p.incomplete],[0,missing,0])
  assert.deepEqual(row.aborted,[])
  assert.deepEqual(row.history,{title:live?'New arrivals Live':'New arrivals A',count:'0',saved:[]})
  if(!row.js||browser!=='firefox')assert.deepEqual(row.cancelledPreloads,[])
  assert.ok(Array.isArray(row.cancelledPreloads))
  const confirmed=new Set()
  for(const item of row.cancelledPreloads){
    assert.deepEqual(verifyPreloads(item.events,savedAssets(builds),'A-'+row.engines[0]),[item])
    assert.ok(!confirmed.has(item.path))
    confirmed.add(item.path)
    assert.ok(item.replacementMs>=0)
    assert.deepEqual([item.reason,item.documentStatus,item.scriptStatus],['NS_BINDING_ABORTED',200,200])
  }
  assert.ok(Number.isSafeInteger(row.blockedScripts)&&row.blockedScripts>=0)
  if(row.js)assert.equal(row.blockedScripts,0)
  else assert.ok(positive(p.slowFonts))
  assert.deepEqual(row.protocols,{http2:p.requests})
  const problems={'POST /records/blue-hour 422':1,'POST /account 422':2,'GET /account 401':2}
  assert.deepEqual(row.iconRequests,p.statuses[404]?[{method:'GET',status:404,posts:9}]:[])
  if(p.statuses[404])problems['GET /favicon.ico 404']=1
  if(lost)problems['POST / 502']=1
  assert.deepEqual(row.statuses,problems)
  const failures=Object.fromEntries(Object.entries(p.statuses).filter(([code])=>Number(code)>=400))
  assert.deepEqual(failures,{401:2,422:3,...(p.statuses[404]?{404:1}:{}),...(lost?{502:1}:{})})
  assert.equal(p.completed,p.requests)
  assert.equal(sum(p.statuses),p.completed)
  assert.equal(p.requests,p.forwarded+p.assets)
  // A, B, replacement B after the kill, rollback A and a fresh B.
  assert.equal(row.readinessRequests,5)
  assert.equal(p.statuses[303],row.js?1:6-missing)
  for(const [status,n] of Object.entries(p.statuses)){
    assert.ok(['200','303','304','401','404','422','502'].includes(status))
    assert.ok(positive(n))
  }
  assert.ok(positive(p.statuses[200])&&positive(p.assets)&&positive(p.requests))
  const a='A-'+row.engines[0],b='B-'+row.engines[1]
  assert.ok(positive(p.engines[a])&&positive(p.engines[b]))
  assert.deepEqual(p.engines,{[a]:p.engines[a],[b]:p.engines[b]})
  // A deliberately lost B reply reached the upstream but returned no
  // engine header. Count it once in the proxy total and in the 502s.
  assert.deepEqual(p.routed,{[a]:p.engines[a],[b]:p.engines[b]+missing})
  assert.equal(sum(p.routed),p.forwarded)
}

export function verifyBrowserCases({browser,builds},name){
  assert.ok(browsers.includes(name))
  assert.equal(browser.browser,name)
  assert.ok(typeof browser.version==='string'&&browser.version)
  assert.equal(browser.cases.length,8)
  const seen=new Set()
  const totals={requests:0,probes:0,completed:0,incomplete:0,blockedScripts:0,cancelledPreloads:0,statuses:{}}
  for(const row of browser.cases){
    verifyCase(row,name,builds)
    totals.probes+=row.readinessRequests
    totals.blockedScripts+=row.blockedScripts
    totals.cancelledPreloads+=row.cancelledPreloads.length
    const {proxy:p}=row
    for(const key of ['requests','completed','incomplete'])totals[key]+=p[key]
    for(const [code,n] of Object.entries(p.statuses))totals.statuses[code]=(totals.statuses[code]??0)+n
    seen.add([...row.engines,row.js].join('/'))
  }
  for(const a of engines)for(const b of engines)for(const js of [true,false])
    assert.ok(seen.has([a,b,js].join('/')))
  return totals
}

export function checkLiveTabs({browser,version,cases},builds){
  assert.ok(browsers.includes(browser)&&typeof version==='string'&&version)
  assert.equal(cases.length,4)
  let requests=0,submissions=0
  for(const [i,row] of cases.entries()){
    assert.equal(row.js,i%2===0)
    verifyCase(row,browser,builds,{live:true,lost:i>=2})
    requests+=row.proxy.requests
    submissions+=row.proxy.posts
  }
  return {browser,version,requests,submissions}
}
