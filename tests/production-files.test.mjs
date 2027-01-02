import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { verifyComparison, verifyFileWorkload } from './production/audit.mjs'
import { fileStats } from './production/files.mjs'
import { latencySeries, tailTimings } from './production/measure.mjs'
import { observeFiles } from './production/profile.mjs'

const config={mode:'compare',mix:'shop',engine:'standalone',peer:'standalone',probe:'files',
  rounds:16,seconds:16,rate:800,warm:4,users:640,limit:64,idle:11}

// Finish in reverse order. Two public file responses are the slowest 1%.
// Another request has more driver delay than one of the slowest two.
function fixture(){
  const tails=tailTimings()
  const fileSamples=observeFiles(tails)
  const scheduled=latencySeries()
  const warmup={total:16}
  const users=16
  const total=3200
  for(let i=total-1;i>=0;i--){
    const n=i+warmup.total
    const slot=(7*(n%users)+Math.floor(n/users))%16
    if(slot!==6&&slot!==12)continue
    const mode=slot===6?'publicFile':'browserAsset'
    const order=Math.floor(i/users)
    const [delay,service]=order===0?[18,2]:order===1?[1,15]:order===2?[10,1]:
      order===3?[0.125,9.9999]:order===4?[0.125,10.0001]:[0.125,0.875]
    const reply={mode,status:200,instance:slot===6?'A-standalone':'assets',
      headers:{cookie:'private'},body:'sensitive'}
    tails.record(i,tails.stage,order===0?64:1,reply,delay,service)
    if(slot===6)scheduled.record(delay+service)
  }
  const timings=scheduled.read()
  assert.equal(tails.receipt.phases.original.count,400)
  const measured={total,peak:64,tails:tails.receipt,byWork:{publicFile:timings,browserAsset:timings},delay:{max:18},service:{max:15}}
  return {row:{fileSamples,warmup,measured},plan:{...config,users}}
}

test('file probe splits the same slowest requests and records no response data',()=>{
  const {row,plan}=fixture()
  assert.doesNotMatch(JSON.stringify(row.fileSamples),/private|sensitive|cookie|standalone/)
  for(const mode of ['publicFile','browserAsset']){
    const v=fileStats(row,mode,plan)
    assert.equal(v.count,200)
    assert.deepEqual(v.slowestPercent,{count:2,meanMs:18,delayMs:9.5,serviceMs:8.5,driverMajority:1,atLimit:1})
    assert.deepEqual(v.scheduled,row.measured.byWork[mode])
  }
  assert.ok(row.fileSamples.publicFile[0][0]>row.fileSamples.publicFile.at(-1)[0])
})

test('file probe rejects altered positions, totals, clocks and workload counts',()=>{
  const {row,plan}=fixture()
  const damage=[
    s=>s.pop(),s=>s.push(s[0]),s=>s[0]=s[1],s=>s[0][0]++,s=>s[0][1]=0,
    s=>s[0][1]=65,s=>s[0][2]=-1,s=>s[0][3]=NaN,s=>s[0][4]+=2,
    s=>s[0].push('secret'),s=>s[0][0]=-1,s=>s[0][0]=row.measured.total,
    s=>{s[0][3]+=1000;s[0][4]+=1000}
  ]
  for(const change of damage){
    const x=structuredClone(row)
    change(x.fileSamples.publicFile)
    assert.throws(()=>fileStats(x,'publicFile',plan),assert.AssertionError)
  }
  const changed=structuredClone(row)
  const event=changed.measured.tails.longest.scheduled
  const sample=changed.fileSamples[event.mode].find(r=>r[0]===event.index)
  sample[2]-=1000
  sample[3]+=1000
  assert.throws(()=>fileStats(changed,event.mode,plan),assert.AssertionError)
  const header=structuredClone(row)
  const slowEvent=header.measured.tails.longest.service
  header.measured.tails.slow[slowEvent.mode].maxHandler={...slowEvent,active:2,handler:0.5}
  assert.throws(()=>fileStats(header,slowEvent.mode,plan),assert.AssertionError)
  assert.throws(()=>fileStats(row,'publicFile',{...plan,users:32}),assert.AssertionError)
  assert.throws(()=>fileStats(row,'unknown',plan),assert.AssertionError)
  const shifted=structuredClone(row)
  shifted.warmup.total--
  assert.throws(()=>fileStats(shifted,'publicFile',plan),assert.AssertionError)
})

test('file samples cannot exceed the raw maximum inside a rounded histogram bucket',()=>{
  const {row,plan}=fixture()
  const {longest}=row.measured.tails
  const mode=longest.service.mode==='browserAsset'?'publicFile':'browserAsset'
  const sample=row.fileSamples[mode].find(r=>r[3]===15000)
  row.measured.service.max=15.007
  sample[2]--
  sample[3]++
  assert.throws(()=>fileStats(row,mode,plan),assert.AssertionError)
})

test('service durations rounded to exactly 10 ms straddle the slow threshold',()=>{
  const {row,plan}=fixture()
  const slow=row.measured.tails.slow.publicFile
  assert.equal(slow.count,2)
  assert.equal(row.fileSamples.publicFile.filter(s=>s[3]===10000).length,2)
  for(const count of [1,2,3]){
    slow.count=count
    fileStats(row,'publicFile',plan)
  }
  for(const count of [0,4]){
    slow.count=count
    assert.throws(()=>fileStats(row,'publicFile',plan),assert.AssertionError)
  }
})

test('file probe rejects an unusable plan before building the shop',()=>{
  for(const [key,value] of Object.entries({rounds:2,seconds:8,warm:2,users:320,rate:400,idle:12,limit:32})){
    const result=spawnSync(process.execPath,['tests/production/load.mjs','--mode','compare',
      '--probe','files','--'+key,String(value),'--output','.work/bad-plan-'+process.pid+'.json'],{encoding:'utf8'})
    assert.equal(result.status,1)
    assert.match(result.stderr,new RegExp('File probe requires --'+key+' '+config[key]))
  }
})

test('only the paired shop diagnostic can collect file samples',()=>{
  for(const [mode,mix,re] of [['compare','public',/shop workload/],['control','shop',/Only compare/],['soak','shop',/Only compare/]]){
    const result=spawnSync(process.execPath,['tests/production/load.mjs','--mode',mode,'--mix',mix,
      '--probe','files','--output','.work/invalid-files-'+process.pid+'.json'],{encoding:'utf8'})
    assert.equal(result.status,1)
    assert.match(result.stderr,re)
  }
  const report={config,builds:{A:{sdk:'a'},B:{sdk:'b'}},qualifies:false,result:{pairs:[]}}
  assert.throws(()=>verifyComparison(report,'standalone','shop'),/control|diagnostic/)
  assert.throws(()=>verifyComparison({...report,qualifies:true},'standalone','shop'),/diagnostic/)
  assert.throws(()=>verifyFileWorkload(report),/balanced pairs/)
  for(const change of [{rounds:2},{idle:0},{probe:'account'},{mix:'public'}])
    assert.throws(()=>verifyFileWorkload({...report,config:{...config,...change}}),assert.AssertionError)
})
