import assert from 'node:assert/strict'
import test from 'node:test'
import { formPlan, reviewForms } from './production/storefront/forms.mjs'

function fixture(pilot=true,loss=()=>0){
  const config=formPlan(pilot),expected={}
  const report={config,pilot,tickMs:0,groups:[]}
  let at=1
  const time=()=>({at,wall:at,span:0})
  const window=(length,valid,invalid)=>{
    const rows=Array.from({length},(_,i)=>[
      ['7','0','3','abc'][i%4],i%2?422:303,i%4<2?7:3,i%2?invalid:valid
    ])
    const stats=value=>({count:length/2,p50:value,p95:value,p99:value})
    const begin=at,elapsedMs=length*4
    at+=elapsedMs
    const start=new Date(begin).toISOString(),finish=new Date(at).toISOString()
    return {rows,valid:stats(valid),invalid:stats(invalid),begin,end:at,start,finish,
      elapsedMs,wallMs:elapsedMs,samplingMs:[0,0],requests:length*1.5}
  }
  for(const position of ['layout','page']){
    expected[position]={}
    for(const engine of ['blood','standalone']){
      const apps={}
      for(const version of ['A','B']){
        const flags=['build']
        if(engine==='standalone'){
          flags.push('--standalone','--offline')
          if(version==='B')flags.push('--no-prerender')
        }
        const routes=Object.fromEntries(['/account','/cart','/catalog/[page]','/search'].map(path=>[
          path,{mode:'islands',widgets:['Counter'],paths:['counter.js'],js:10}
        ]))
        const app={engine,version,flags,build:'app',sdk:version,source:position,host:'host',binary:'binary',routes}
        expected[position][version+'-'+engine]=structuredClone(app)
        apps[version]=app
      }
      const pairs=[]
      for(let i=0;i<config.pairs;i++){
        const order=['AB','BA','BA','AB'][i%4],pair={order}
        for(const key of order){
          const extra=key==='B'&&position==='layout'&&engine==='blood'?loss(i):0
          const start=time()
          at+=10
          const sample=cpuMs=>({cpuMs,rssMiB:51,fds:20,pids:engine==='blood'?[123,456]:[123]})
          const warmup=window(config.warmPosts,3,2)
          const windows=Array.from({length:3},()=>window(config.posts,2+extra,1))
          const closing=time()
          at+=10
          pair[key]={engine,sdk:key,start,readyMs:7,warmup,windows,closing,stop:time(),before:sample(10),after:sample(130)}
          at+=10
        }
        pairs.push(pair)
      }
      report.groups.push({position,engine,apps,pairs})
    }
  }
  return {report,expected,check:()=>reviewForms(report,pilot,expected)}
}

test('separate redirects from invalid forms, warmups and application runtime',()=>{
  const {check}=fixture(false,i=>i<12 ? .12 : 0)
  const {counts,result,alerts,watch}=check()
  assert.deepEqual(counts,{posts:166400,extraGets:83200,warm:12800,measured:153600})
  const cart=result.blood.layout
  assert.equal(cart['valid/p95'].deltaPct,6)
  assert.equal(cart['valid/p95'].worse,12)
  assert.equal(cart['invalid/p95'].deltaPct,0)
  assert.equal(cart.cpuUs.candidate,100)
  assert.equal(result.standalone.layout['valid/p95'].consistent,false)
  assert.deepEqual(alerts,['p50','p95','p99'].map(k=>({engine:'blood',key:'layout/valid/'+k})))
  assert.deepEqual(watch,[])
})

test('exactly five percent passes and a slowdown in one launch order remains visible',()=>{
  const {check}=fixture(false,i=>[0,3].includes(i%4) ? .22 : .1)
  const {result,alerts,watch}=check()
  const timing=result.blood.layout['valid/p95']
  assert.equal(timing.worse,8)
  assert.deepEqual(timing.costByOrder,[11,5])
  assert.deepEqual(alerts,[])
  assert.equal(watch.length,3)
})

test('keep legitimate low resolution CPU data out of ratios',()=>{
  const f=fixture()
  f.report.tickMs=20
  const {result,watch}=f.check()
  assert(!('cpuUs' in result.standalone.page))
  assert.equal(watch.length,4)
  assert.equal(result.standalone.page['valid/p95'].previous,2)
})

test('a pilot, corrupt data, missing process or a changed fixture cannot pass',()=>{
  const f=fixture()
  f.check()
  assert.throws(()=>reviewForms(f.report,false,f.expected))
  for(const corrupt of [
    (g,t)=>g.engine='other',
    (g,t)=>g.apps.B.binary='different',
    (g,t)=>g.apps.A.source='changed',
    (g,t)=>g.pairs.pop(),
    (g,t)=>g.pairs[0].order='BA',
    (g,t)=>g.pairs[0].B.start=t.start,
    (g,t)=>t.sdk='wrong',
    (g,t)=>t.after.pids[0]++,
    (g,t)=>t.after.cpuMs=0,
    (g,t)=>t.closing.wall+=80,
    (g,t)=>t.readyMs=10000,
    (g,t)=>t.warmup.rows[3][2]=7,
    (g,t)=>t.windows[0].rows[0][1]=422,
    (g,t)=>t.windows[1].rows.pop(),
    (g,t)=>t.windows[1].rows[0][3]=Infinity,
    (g,t)=>t.windows[0].valid.p95++,
    (g,t)=>t.windows[2].invalid.p50++,
    (g,t)=>t.windows[1]=t.windows[0],
    (g,t)=>t.windows[0].requests--,
    (g,t)=>t.windows[0].rows[0][3]=1000
  ]){
    const {report,check}=fixture()
    const g=report.groups[1]
    corrupt(g,g.pairs[0].A)
    assert.throws(check,String(corrupt))
  }
})
