import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {displayData,render} from '../bench/peers/report.mjs'
import {median} from '../bench/launch/analyze.mjs'
import {currentPackages,stagedTree} from '../bench/peers/current.mjs'
import {loss,summarize,edge,runtimePairs,traffic,checkBlockClocks,verifyAnalysis} from '../bench/peers/review.mjs'

test('replay exact ties without accepting a changed measurement or a missing field',()=>{
  const data={delta:-0,halves:[0.1,0,-0],elapsed:5.000000000000001}
  const json=v=>JSON.stringify(v,null,2)+'\n'
  assert.throws(()=>assert.deepEqual(JSON.parse(json(data)),data))
  verifyAnalysis(json(data),data)
  for(const change of [
    {elapsed:5},{elapsed:undefined},{delta:0.00000001},{halves:[0.1,0]},{unrecorded:1}
  ])assert.throws(()=>verifyAnalysis(json({...data,...change}),data),/differs/)
  for(const elapsed of [Infinity,NaN,undefined]){
    const invalid={...data,elapsed}
    assert.throws(()=>verifyAnalysis(json(invalid),invalid))
  }
})

test('reconcile successful startup, route probes, refusals, warmups and measured reads',()=>{
  const one={header:{mode:'pilot',ids:['a','b'],rounds:1},
    starts:[{attempts:3},{attempts:1}],blocks:[{n:128,warm:64},{n:128,warm:64}],
    routeChecks:194,total:256}
  assert.deepEqual(traffic(one),{
    startupResponses:2,routeChecks:194,refused:2,warm:128,measured:256,verified:580,attempts:582})
  const study={...one,header:{...one.header,mode:'study'},routeChecks:0}
  assert.deepEqual(traffic(study),{
    startupResponses:2,routeChecks:0,refused:2,warm:128,measured:256,verified:386,attempts:388})
  for(const bad of [{routeChecks:193},{routeChecks:undefined},{total:255},
    {starts:[{attempts:0},{attempts:9}]},{starts:[{attempts:1}]},
    {blocks:[{n:256,warm:-1}]}])assert.throws(()=>traffic({...one,...bad}))
  assert.throws(()=>traffic({...study,routeChecks:194}))
})

test('reject clock disagreement inside a timed block at the 50 ms limit',()=>{
  const one={at:'2026-12-31T01:00:00.000Z',endedAt:'2026-12-31T01:00:01.000Z',ms:1000.25}
  assert.equal(checkBlockClocks([one,{...one,ms:951}]),49)
  for(const bad of [{ms:950},{ms:1050},{ms:-1},{endedAt:'invalid'},{at:undefined}]){
    assert.throws(()=>checkBlockClocks([one,{...one,...bad}]))
  }
})

const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
function entry(name,version) {
  const integrity='sha512-'+createHash('sha512').update(name+version).digest('base64')
  return {name,version,integrity,filename:name+'-'+version+'.tgz'}
}

test('staging records names and contents independently of the input receipt',t=>{
  const dir=mkdtempSync(join(tmpdir(),'vessel-peer-files-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const item=join(dir,'catalog.ts')
  writeFileSync(item,'a')
  const before=stagedTree(dir)
  writeFileSync(join(dir,'peers.json'),'receipt')
  assert.equal(stagedTree(dir),before)
  writeFileSync(item,'b')
  assert.notEqual(stagedTree(dir),before)
  writeFileSync(item,'a')
  renameSync(item,join(dir,'other.ts'))
  assert.notEqual(stagedTree(dir),before)
  symlinkSync('other.ts',item)
  assert.throws(()=>stagedTree(dir))
})

test('the eight-server comparison pins the website package, receipt, listener and embedded host',t=>{
  const dir=mkdtempSync(join(tmpdir(),'vessel-peers-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const version='0.2.0-alpha.91',target='linux-arm64',control=entry('vessel-react','0.2.0-alpha.32')
  control.resolved='https://registry.npmjs.org/vessel-react/-/'+control.filename
  const framework=entry('vessel-react',version)
  const runtime={...entry('vessel-react-runtime-linux-arm64','0.2.0-alpha.8'),hostSha256:hash('host')}
  const release={version,framework,runtimes:{[target]:runtime}}
  const receipt={commit:'a'.repeat(40),release,native:{version:runtime.version,
    hosts:{[target]:{sha256:hash('host')}},listeners:{[target]:hash('listener')}}}
  function verify(update=()=>{},site=control) {
    const copy=structuredClone(receipt)
    update(copy)
    const manifest=JSON.stringify(copy.release)
    writeFileSync(join(dir,'manifest.json'),manifest)
    copy.manifestSHA256=hash(manifest)
    const bytes=JSON.stringify(copy)
    writeFileSync(join(dir,'receipt.json'),bytes)
    return currentPackages(dir,hash(bytes),site)
  }
  const valid=verify()
  assert.equal(valid.archives.reference,control.integrity)
  assert.equal(valid.current.hostSHA256,runtime.hostSha256)
  assert.equal(valid.current.listeners.vessel,hash('listener'))
  assert.throws(()=>currentPackages(dir,hash('different'),control))
  writeFileSync(join(dir,'manifest.json'),'{}')
  assert.throws(()=>currentPackages(dir,valid.current.receipt,control))
  for(const change of [
    r=>r.native.listeners[target]='mismatch',
    r=>r.native.hosts[target].sha256=hash('another'),
    r=>r.native.version='older',
    r=>r.release.framework.filename='../other.tgz',
    r=>r.release.runtimes[target].filename='other.tgz',
    r=>r.release.framework.integrity=control.integrity,
    r=>r.release.framework.version='elsewhere'
  ])assert.throws(()=>verify(change))
  assert.throws(()=>verify(undefined,{...control,resolved:'file:another.tgz'}))
})

test('declines to call a single disrupted half a repeatable regression',()=>{
  const stat=(paired,halves)=>loss({paired,halves,wins:1,ties:1}).status
  assert.equal(stat(-6.5,[-7,-6]),'regression')
  assert.equal(stat(-9,[-25,3]),'watch')
  assert.equal(stat(-5,[-5,-5]),'within budget')
  const boundary=100*(1-1.05)
  assert.equal(stat(boundary,[boundary,boundary]),'within budget')
  assert.equal(stat(-5.0001,[-5.0001,-5.0001]),'regression')
  assert.equal(stat(6.5,[6,7]),'within budget')
  assert.equal(loss(null).status,'unmeasured')
  assert.throws(()=>loss({paired:4,halves:[0,NaN],wins:2,ties:0}))
})

test('distinguishes a repeatable difference from a narrow or split result',()=>{
  const read=(paired,halves,interval)=>edge({paired,halves,interval,wins:14,ties:0}).direction
  assert.equal(read(4,[5,3],[0.25,7]),'ahead')
  assert.equal(read(-8,[-7,-9],[-12,-1]),'behind')
  assert.equal(read(1,[2,1],[0,2]),'mixed')
  assert.equal(read(6,[14,-1],[1,9]),'mixed')
  assert.equal(read(-2,[-3,-1],[-3,1]),'mixed')
  assert.equal(edge(null).direction,'unmeasured')
  assert.throws(()=>read(5,[5,5],[8,9]))
  assert.throws(()=>read(5,[5,5],[4,Infinity]))
})

test('tracks the public baseline while ranking each workload separately',()=>{
  const ids=['vessel','reference','standalone','next']
  const starts=[],blocks=[]
  for(let i=0;i<24;i++)for(const id of ids){
    starts.push({id,index:i,firstMs:id==='vessel'?9:10})
    blocks.push({id,index:i,tag:'paced',dispatch95:id==='reference'?0.1:0.12})
  }
  const entries={
    vessel:{rate:500,p95:1.3,dispatch95:0.12,cpuTicks:24},
    reference:{rate:501,p95:1.6,dispatch95:0.1,cpuTicks:8},
    standalone:{rate:499,p95:1,dispatch95:0.2,cpuTicks:12},
    next:{rate:502,p95:2,dispatch95:0.3,cpuTicks:32}
  }
  const compare={vessel:{reference:{
    cpu:{paired:-50,halves:[-60,-40],wins:0,ties:0},
    p95:{paired:7,halves:[6,8],wins:20,ties:0}
  }}}
  const strong={paired:35,halves:[30,40],interval:[28,42],wins:24,ties:0}
  const weak={paired:-1,halves:[-1,1],interval:[-2,3],wins:9,ties:0}
  compare.vessel.next={p95:strong,rate:weak}
  compare.standalone={next:{p95:strong,rate:weak}}
  const mock={header:{ids,rounds:24},starts,blocks,
    summary:{paced:entries,ssr32:entries},comparisons:{paced:compare,ssr32:compare}}
  // The staged analyzer checks all 24 rounds. The original launch
  // analyzer uses 12, so assert the entire input here independently.
  function pair(a,b) {
    assert.equal(a.length,24)
    assert.equal(b.length,24)
    const value=a[0]===9?10:-20
    assert(a.every(x=>x===(value===10?9:0.12)))
    assert(b.every(x=>x===(value===10?10:0.1)))
    return {paired:value,halves:[value,value],wins:value>0?24:0,ties:0}
  }
  const report=summarize(mock,median,pair)
  assert.deepEqual(report.leaders.paced,{p95:'standalone'})
  assert.deepEqual(report.leaders.ssr32,{p95:'standalone',rate:'next'})
  assert.equal(report.compare.startup.firstMs.gain,10)
  assert.deepEqual(report.workloads.paced.vessel,{p95Ms:1.3})
  assert.deepEqual(report.workloads.ssr32.standalone,{p95Ms:1,requestsPerSecond:499})
  assert.deepEqual(report.peers.ssr32.next.vessel.p95,{gain:35,interval:[28,42],wins:24,ties:0,direction:'ahead'})
  assert.equal(report.peers.ssr32.next.standalone.rate.direction,'mixed')
  assert(!('rate' in report.peers.paced.next.standalone))
  assert(!('reference' in report.peers.ssr32))
  assert.deepEqual(report.regressions,['paced/dispatch95'])
  assert.deepEqual(report.watch,['paced/cpu','ssr32/cpu'])
  mock.header.rounds=1
  assert.throws(()=>summarize(mock,median,pair),/pilot/)
})

test('separates the listener comparison from the executable comparison',()=>{
  const fields=gain=>Object.fromEntries(['rate','p95','cpu','rss'].map(k=>[k,{
    paired:gain,interval:[gain-1,gain+1],halves:[gain,gain],wins:gain>0?24:0,ties:0
  }]))
  const arm=ticks=>({cpu:60,rss:100,cpuTicks:ticks,n:2000,failed:0})
  const entries={vessel:arm(10),standalone:arm(40),node:arm(9)}
  const data={vessel:{node:fields(12)},standalone:{vessel:fields(-2)}}
  const result=runtimePairs(entries,data,false)
  assert.equal(result.bloodVsNode.p95.direction,'ahead')
  assert.equal(result.bloodVsNode.cpu.direction,'unmeasured')
  assert.equal(result.bloodVsNode.rate.gain,12)
  assert.equal(result.standaloneVsBlood.cpu.direction,'behind')
  assert.deepEqual(result.standaloneVsBlood.rss.interval,[-3,-1])
  assert.equal(result.standaloneVsBlood.rate.gain,-2)
  const fixed=runtimePairs(entries,data,true)
  assert(!('rate' in fixed.bloodVsNode))
  assert(!('rate' in fixed.standaloneVsBlood))
  delete data.standalone.vessel.p95
  assert.throws(()=>runtimePairs(entries,data,true))
})

test('include only verified aggregates in the portable study report',()=>{
  const ids=['standalone','next','router','vessel','pages','start','reference','node']
  const versions={'react-router':'router','@tanstack/react-start':'start',next:'next',react:'react'}
  const rows=fn=>Object.fromEntries(ids.map(id=>[id,fn(id)]))
  const header={ids,rounds:24,input:hash('inputs'),node:'v26.15.1',cores:8,builds:rows(()=>({versions}))}
  const fields={rate:512,p50:.5,p95:1,p99:2,first95:.9,cpu:60,rss:88}
  const result={mode:'study',input:header.input,raw:hash('samples')}
  const entries=rows(id=>({...fields,cpuTicks:id==='node'?9:20,failed:0}))
  const pairs=rows(()=>Object.fromEntries(Object.keys(fields).map(key=>[key,{
    paired:4,interval:[1,7],halves:[3,5],wins:19,ties:0
  }])))
  const same={vessel:pairs,standalone:pairs}
  const report={header,sha256:result.raw,summary:{ssr32:entries,paced:entries},
    comparisons:{ssr32:same,paced:same},blocks:[{raw:'omit these samples'}]}
  const data=displayData({result,report})
  assert.equal(data.values.ssr32.node.cpu,null)
  assert.equal(data.values.ssr32.next.rate,512)
  assert(!Object.hasOwn(data.values.paced.next,'rate'))
  assert(!Object.hasOwn(data.pairs.paced.vessel.next,'rate'))
  assert.equal(data.pairs.ssr32.vessel.node.cpu.direction,'unmeasured')
  assert.equal(data.pairs.ssr32.standalone.next.p95.direction,'ahead')
  assert.equal(data.values.paced.pages.p99,2)
  const page=render({...data,candidate:'Display <alpha> & test'})
  assert(!page.includes('omit these samples'))
  assert(!page.includes('Display <alpha>'))
  assert(!page.includes('<!--verified-study-->'))
  const literal=page.match(/<script id="study" type="application\/json">(.+?)<\/script>/)[1]
  assert.equal(JSON.parse(literal).candidate,'Display <alpha> & test')
  assert.throws(()=>displayData({report,result:{...result,mode:'pilot'}}),/full study/)
  assert.throws(()=>displayData({report,result:{...result,raw:hash('other')}}))
  entries.router.failed=1
  assert.throws(()=>displayData({report,result}))
})
