import assert from 'node:assert/strict'
import test from 'node:test'
import { checkLiveTabs, verifyBrowserCases } from './production/browser-audit.mjs'

function visit({a='blood',b='standalone',js=true,lost=false,live=true,icon=false}={}){
  const left='A-'+a, right='B-'+b
  const codes=js?[200,200,422,422,303]:[303,303,422,422,303]
  const statuses={200:28,303:js?1:lost?5:6,401:2,422:3}
  if(lost)statuses[502]=1
  if(icon)statuses[404]=1
  const requests=Object.values(statuses).reduce((x,y)=>x+y,0)
  const routed={[left]:12,[right]:requests-16}
  return {
    engines:[a,b],js,writerLostBeforeBrowserAck:true,lostBeforeHeaders:lost,
    shopSessions:2,preparedSessions:2,firstSaves:2,committedRevisions:1,
    writes:['/','/records/after-rain','/saved',...Array(5).fill('/account')],
    accountUpdates:codes.map((status,i)=>({browserPosts:4+i,accepted:5+i,forwarded:5+i,
      executions:5+i,commits:1,reply:{status,engine:a,instance:left},attempts:[i===0?1:2,i<2?0:1,1]})),
    expectedErrors:[...(lost?[[502,'/']]:[]),[401,'/account'],[422,'/account'],[422,'/account']],
    executions:9,aborted:[],history:{title:live?'New arrivals Live':'New arrivals A',count:'0',saved:[]},
    cancelledPreloads:[],blockedScripts:js?0:14,protocols:{http2:requests},readinessRequests:5,
    statuses:{'POST /records/blue-hour 422':1,'POST /account 422':2,'GET /account 401':2,
      ...(lost?{'POST / 502':1}:{}),...(icon?{'GET /favicon.ico 404':1}:{})},
    iconRequests:icon?[{method:'GET',status:404,posts:9}]:[],
    proxy:{requests,statuses,assets:4,forwarded:requests-4,completed:requests,incomplete:0,
      wrongEngine:0,failed:Number(lost),slowFonts:js?0:1,posts:9,forwardedPosts:9,routed,
      engines:{[left]:routed[left],[right]:routed[right]-Number(lost)}}
  }
}

function drill(){
  return {browser:'chrome',version:'1',cases:[
    visit({icon:true}),visit({js:false}),visit({lost:true}),visit({js:false,lost:true})
  ]}
}

test('the live browser review reconciles both lost replies, native form redirects and five readiness probes',()=>{
  const record=drill()
  const summary=checkLiveTabs(record)
  assert.equal(summary.requests,record.cases.reduce((total,c)=>total+c.proxy.requests,0))
  assert.equal(summary.submissions,36)
  for(const change of [
    c=>{c.proxy.statuses[200]--;c.proxy.statuses[500]=1},
    c=>{c.proxy.statuses[200]--;c.proxy.statuses[303]++},
    c=>c.proxy.statuses[200]++, c=>c.readinessRequests--,
    c=>c.writes.pop(),c=>c.expectedErrors.pop(),c=>c.blockedScripts++,
    c=>c.proxy.engines['unidentified']=3,c=>c.proxy.routed['B-standalone']--,
    c=>{c.proxy.routed['A-blood']--;c.proxy.engines['A-blood']--},
    c=>c.statuses['POST / 500']=1,c=>c.cancelledPreloads.push({}),
    c=>c.iconRequests.pop(),c=>c.accountUpdates[2].executions++,
    c=>c.proxy.assets-=0.25,c=>c.proxy.incomplete++,c=>c.aborted.push('/saved')
  ]){
    const altered=structuredClone(record)
    change(altered.cases[0])
    assert.throws(()=>checkLiveTabs(altered),assert.AssertionError,String(change))
  }
  for(const change of [
    rows=>rows[1].proxy.slowFonts=0,rows=>rows[2].expectedErrors.shift(),
    rows=>rows[3].proxy.engines['B-standalone']++,rows=>rows[3].proxy.statuses[502]++,
    rows=>rows[3].proxy.statuses[303]++,rows=>rows[3]=structuredClone(rows[1])
  ]){
    const altered=structuredClone(record)
    change(altered.cases)
    assert.throws(()=>checkLiveTabs(altered),assert.AssertionError,String(change))
  }
})

test('ordinary browser evidence requires every deployment pairing and cannot reuse a lost reply',()=>{
  const cases=[]
  for(const a of ['blood','standalone'])for(const b of ['blood','standalone'])
    for(const js of [true,false])cases.push(visit({a,b,js,live:false}))
  const report={browser:{browser:'webkit',version:'1',cases}}
  const result=verifyBrowserCases(report,'webkit')
  assert.equal(result.probes,40)
  assert.equal(result.requests,result.completed)
  assert.equal(result.incomplete,0)
  assert.equal(result.statuses[303],28)
  assert.equal(result.statuses[502],undefined)
  assert.throws(()=>verifyBrowserCases(report,'chrome'),assert.AssertionError)
  cases[0]=visit({a:'blood',b:'blood',live:false,lost:true})
  assert.throws(()=>verifyBrowserCases(report,'webkit'),assert.AssertionError)
  cases[0]=cases[1]
  assert.throws(()=>verifyBrowserCases(report,'webkit'),assert.AssertionError)
})
