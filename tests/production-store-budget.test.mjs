import assert from 'node:assert/strict'
import test from 'node:test'
import {checkCohort,findings} from './production/storefront/budget.mjs'
import {schedule,settings} from './production/storefront/report.mjs'

const commit='a'.repeat(40)
function cohort(){
  const machine={commit,cpu:'same'}
  const timed=(position,start)=>{
    const apps={}
    for(const version of ['A','B'])for(const engine of ['blood','standalone']){
      const flags=['build']
      if(engine==='standalone')flags.push('--standalone','--offline',...(version==='B'?['--no-prerender']:[]))
      apps[version+'-'+engine]={build:{version,engine,flags,source:position,build:position+version,
        sdk:'sdk'+version,binary:position+'-binary-'+version,host:'host'+version,routes:{}}}
    }
    return {position,pilot:false,apps,machine:{...machine},interval:{
      start:new Date(start).toISOString(),finish:new Date(start+500).toISOString(),begin:start,end:start+500
    }}
  }
  const layout=timed('layout',1000)
  const memory=(engine,start)=>({
    position:'layout',clients:48,engine,machine:{...machine},
    builds:Object.fromEntries(['A','B'].map(v=>[v,structuredClone(layout.apps[v+'-'+engine].build)])),
    runs:[{samples:[{at:start,wall:start},{at:start+500,wall:start+500}]}]
  })
  return {layout,page:timed('page',2000),blood:memory('blood',3000),standalone:memory('standalone',4000)}
}

test('the budget needs both placements, both memory checks and one build on one host',()=>{
  const reports=cohort()
  checkCohort(reports,commit)
  assert.throws(()=>checkCohort(reports,'b'.repeat(40)))
  for(const change of [
    r=>delete r.layout,r=>delete r.standalone,r=>r.page=structuredClone(r.layout),r=>r.page.pilot=true,
    r=>r.page.machine.cpu='different',r=>r.page.engine='blood',r=>r.page.apps['B-standalone'].build.host='old',
    r=>r.blood.machine.commit='old',r=>r.standalone.clients=12,r=>r.standalone.position='page',
    r=>r.blood.engine='node',r=>r.blood.builds.A.sdk='substitute',r=>r.standalone.builds.B.binary='another',
    r=>r.page.apps['B-blood'].build.sdk='other',r=>r.page.apps['A-blood'].build.source='layout',
    r=>r.page.interval.begin=1100,r=>r.layout.interval.finish=new Date(2100).toISOString(),
    r=>r.blood.runs[0].samples[0].at=2400,r=>r.standalone.runs[0].samples[0].wall+=100,
    r=>r.blood.runs[0].samples[1].at=2000
  ]){
    const altered=structuredClone(reports)
    change(altered)
    assert.throws(()=>checkCohort(altered,commit),String(change))
  }
})

test('timing and per-route findings stay with the affected runtime',()=>{
  const config=settings(),reads=schedule(config).map(trial=>{
    const routes=Object.fromEntries(['catalog','search','signedIn','anonymous','cart'].map(name=>[name,{requests:10,p95:1}]))
    if(trial.engine==='standalone'&&trial.version==='B'&&trial.clients===12)routes.signedIn.p95=1.06
    return {case:trial,sample:{windows:Array(3).fill({routes})}}
  })
  const summary={alerts:[{engine:'blood',clients:48,name:'cpuUs'}]}
  assert.deepEqual(findings({position:'page',pilot:false,config,reads,summary}),[
    ['blood','page/48/cpuUs'],['standalone','page/12/signedIn/p95']
  ])
  assert.deepEqual(findings({engine:'blood',summary:{alerts:['settled/rssMiB']}}),[['blood','memory/settled/rssMiB']])
})
