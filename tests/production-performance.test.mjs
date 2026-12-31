import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { digest, json } from './support.mjs'
import { verifyWindows } from './production/performance-windows.mjs'
import { decisions, verifyExit } from './production/performance.mjs'
import { completedBursts, includeCompleted } from './production/completed-bursts.mjs'

function fixture(){
  const machine={node:'test',arch:'arm64'}
  const commit='a'.repeat(40),receipt='b'.repeat(64),previous='c'.repeat(64),comparison='d'.repeat(64),full='e'.repeat(64)
  const pins={revision:commit,previous:{sdk:'A',version:'old',build:'a'.repeat(16)},
    candidate:{sdk:'B',version:'new',build:'b'.repeat(16)}}
  const driver={pins,machine:{...machine,os:'linux',commit}}
  const retention=structuredClone(driver)
  retention.pins.previous.build='c'.repeat(16)
  retention.pins.candidate.build='d'.repeat(16)
  const decision=()=>({beta:'unverified',blocked:[],watch:[]})
  const store=()=>({investigate:[]})
  return {
    proof:{commit,receipt,previous,comparison,full,sdk:'B'},
    rollout:{commit,receipt,measured:{full,live:comparison},decisions:{
      default:decision(),standalone:decision(),standaloneLive:decision()
    }},
    mixed:{archives:{previous:{integrity:'A'},current:{integrity:'B'}},machine},
    live:{soak:true,tools:commit,inputs:{receipt,comparison,previous,machine,release:commit,comparisonBlocks:[]}},
    storefront:{machine:{...machine,commit},inputs:{commit,receipt,previous},byEngine:{blood:store(),standalone:store()}},
    postgres:{...structuredClone(driver),summary:{},blocked:[]},
    retention
  }
}

test('Local evidence cannot grant a beta or transfer a win between modes',()=>{
  const f=fixture()
  const first=decisions(f)
  assert.deepEqual(first,f.rollout.decisions)
  f.rollout.decisions.standalone={beta:'blocked',blocked:['public/CPU'],watch:[]}
  f.postgres.summary.cpu={investigate:true,consistent:true}
  f.postgres.summary.rss={investigate:true,consistent:false}
  f.postgres.blocked.push('cpu')
  f.storefront.byEngine.blood.investigate.push('layout/48/p95')
  const d=decisions(f)
  assert.deepEqual(d.default,{beta:'blocked',blocked:['storefront/layout/48/p95','postgres/cpu'],watch:['postgres/rss']})
  assert.deepEqual(d.standalone,f.rollout.decisions.standalone)
  assert.equal(d.standaloneLive.beta,'unverified')
  f.storefront.byEngine.standalone.investigate.push('memory/settled/rssMiB')
  const last=decisions(f)
  for(const scope of [last.standalone,last.standaloneLive]){
    assert.equal(scope.beta,'blocked')
    assert(scope.blocked.includes('storefront/memory/settled/rssMiB'))
  }
  assert.deepEqual(d.default,last.default)
  assert.deepEqual(first.default,{beta:'unverified',blocked:[],watch:[]})
})

test('include the paired cart only for the matching runtime and release',()=>{
  const f=fixture()
  const {commit,receipt,previous,sdk}=f.proof
  f.forms={pins:{commit,receipt,previous,sdk},pilot:false,machine:structuredClone(f.storefront.machine),
    summary:{alerts:[{engine:'standalone',key:'layout/valid/p95'}],watch:[{engine:'blood',key:'page/cpuUs'}]}}
  assert.throws(()=>decisions(f))
  f.proof.forms='f'.repeat(64)
  const result=decisions(f)
  assert.deepEqual(result.default,{beta:'unverified',blocked:[],watch:['forms/page/cpuUs']})
  assert.deepEqual(result.standaloneLive,{beta:'blocked',blocked:['forms/layout/valid/p95'],watch:[]})
  assert.deepEqual(result.standalone,result.standaloneLive)
  for(const corrupt of [
    f=>delete f.forms,
    f=>f.forms.pilot=true,
    f=>f.forms.pins.receipt='other',
    f=>f.forms.pins.sdk='old',
    f=>f.forms.pins.previous='mixed',
    f=>f.forms.machine.arch='other',
  ]){
    const altered=structuredClone(f)
    corrupt(altered)
    assert.throws(()=>decisions(altered))
  }
})

test('PostgreSQL compares the same packages in two independently built fixtures',()=>{
  const f=fixture()
  assert.notDeepEqual(f.retention.pins,f.postgres.pins)
  assert.deepEqual(decisions(f),f.rollout.decisions)
  for(const side of ['previous','candidate']){
    for(const trial of ['postgres','retention']){
      for(const [name,value] of [['version','wrong'],['sdk','wrong'],['build',null],['build','x'.repeat(16)]]){
        const changed=structuredClone(f)
        changed[trial].pins[side][name]=value
        assert.throws(()=>decisions(changed),side+' '+trial+' '+name)
      }
    }
    const same=structuredClone(f)
    same.retention.pins[side].build=same.postgres.pins[side].build
    assert.throws(()=>decisions(same),'missing the instrumentation in '+side)
  }
})

test('Reject mixed releases, partial runs, missing performance failures and changed inputs',()=>{
  for(const corrupt of [
    f=>f.proof.receipt='other',f=>f.proof.sdk='A',f=>f.proof.full='other',f=>f.proof.comparison='other',
    f=>f.rollout.decisions.default.beta='ready',f=>delete f.rollout.decisions.standalone,
    f=>f.rollout.decisions.standaloneLive.blocked.push('lost'),
    f=>f.live.inputs.comparisonBlocks.push('cpu'),f=>f.live.soak=false,f=>f.live.tools='other',
    f=>f.live.inputs.receipt='other',f=>f.live.inputs.previous='other',f=>f.live.inputs.comparison='other',
    f=>f.mixed.machine={node:'other'},f=>f.mixed.archives.previous.integrity='other',
    f=>f.storefront.inputs.commit='other',f=>f.storefront.inputs.receipt='other',
    f=>f.storefront.inputs.previous='other',f=>f.storefront.machine.node='other',
    f=>f.postgres.pins.previous.sdk='other',f=>f.postgres.machine.commit='other',
    f=>f.retention.pins.revision='other',f=>f.retention.machine.node='other',
    f=>f.postgres.pins.candidate.sdk='other',f=>f.postgres.blocked.push('cpu'),
    f=>f.postgres.summary.cpu={consistent:true,investigate:true}
  ]){
    const f=fixture()
    corrupt(f)
    assert.throws(()=>decisions(f),String(corrupt))
  }
})

test('A verifier crash cannot be reported as an ordinary performance finding',()=>{
  const run=(src,code)=>verifyExit(process.cwd(),['--eval',src],process.env,code,'ignore')
  run('process.exitCode=1',1)
  run('process.exit(1)',1)
  run('process.exitCode=0',0)
  assert.throws(()=>run('throw Error("bad measurement")',1))
  assert.throws(()=>run('process.exitCode=1',0))
  assert.throws(()=>run('process.exitCode=0',1))
})

// Both versions finish the 288 attempts in the same time. A candidate
// can look just as fast by turning additional successes into fast 503s.
function overloadFixture(){
  const cases=[]
  for(let i=0;i<32;i++){
    const engines=i%4<2?['blood','standalone']:['standalone','blood']
    for(const engine of engines)for(const name of i%2?'BA':'AB'){
      const n=engine==='standalone'&&name==='B'?216:240
      const burst=Array.from({length:288},(_,k)=>k<n?{status:200,ms:90}:{status:503,ms:1})
      cases.push({engine,name,burst,status:{200:n,503:288-n},trafficMs:100,
        atCapacity:{cpuMs:10},recovered:{cpuMs:10+n/10}})
    }
  }
  return {rounds:32,cases}
}

test('Burst costs count successes and charge the full cost of failures',()=>{
  const trial=overloadFixture()
  for(const row of trial.cases){
    if(row.name==='A'){
      row.burst.at(-1).status=502
      row.status[503]--
      row.status[502]=1
    }else if(row.engine==='blood'){
      for(const r of row.burst)if(r.status===200)r.ms=99
      row.recovered.cpuMs+=2.4
    }
  }
  const {blood,standalone}=completedBursts(trial)
  assert.equal(standalone.count.deltaPct,-10)
  assert.equal(standalone.rps.previous,2400)
  assert.equal(standalone.rps.candidate,2160)
  assert.equal(standalone.rps.worse,32)
  assert(standalone.rps.consistent)
  assert.equal(standalone.p95.deltaPct,0)
  assert.equal(standalone.cpuUs.deltaPct,0)
  assert.equal(blood.p95.deltaPct,10)
  assert.equal(blood.cpuUs.deltaPct,10)
  assert(blood.p95.consistent&&blood.cpuUs.consistent)
  assert.equal(blood.rps.deltaPct,0)
})

test('A launch-order effect stays visible without a repeatable slowdown',()=>{
  const trial=overloadFixture()
  for(const [i,row] of trial.cases.entries()){
    if(row.name==='B'&&row.engine==='blood'&&Math.floor(i/4)%2===0)
      for(const r of row.burst)if(r.status===200)r.ms=100
  }
  const m=completedBursts(trial)
  assert(m.blood.p99.investigate&&!m.blood.p99.consistent)
  const d=decisions(fixture())
  d.standalone.blocked.push('prior')
  d.standalone.beta='blocked'
  includeCompleted(d,m)
  assert(d.default.watch.includes('completed/p99'))
  assert.equal(d.default.beta,'unverified')
  assert.deepEqual(d.standalone.blocked,['prior','completed/rps','completed/count'])
  assert.deepEqual(d.standaloneLive.blocked,['completed/rps','completed/count'])
  assert.equal(d.standaloneLive.beta,'blocked')
})

test('Require all raw replies, both orders and an unchanged result mix',()=>{
  const original=overloadFixture()
  for(const edit of [
    v=>v.rounds=8,v=>v.cases.pop(),v=>v.cases[3].name='A',v=>v.cases[2].engine='blood',
    v=>v.cases[0].burst.pop(),v=>v.cases[0].burst[0].status=503,
    v=>v.cases[0].burst[0].ms=101,v=>v.cases[0].trafficMs=0,
    v=>v.cases[0].recovered.cpuMs=v.cases[0].atCapacity.cpuMs
  ]){
    const trial=structuredClone(original)
    edit(trial)
    assert.throws(()=>completedBursts(trial),assert.AssertionError)
  }
})

// Only this fixture compresses time. The real drivers require complete runs.
// Use a single sequence so every transition can be checked to the millisecond.
function timedReports(write,f,bursts){
  let at=Date.UTC(2026,0,1)
  const date=n=>new Date(n).toISOString()
  const slot=()=>({start:date(at),finish:date(at+=10)})
  const step=()=>({start:slot().start,wallMs:10})
  const timed=()=>({timing:step()})
  const trial=()=>({checks:{opening:step()},warmup:step(),measured:step()})
  const pair=build=>({order:'BA',B:build(),A:build()})
  const compare=(shop=false)=>({result:{pairs:[pair(shop?trial:()=>({warmup:step(),measured:step()}))]}})
  const comparison=f.proof.comparison=write('grid/live.json',compare())
  const add=(k,data)=>f.mixed.receipts[k]={sha256:write('grid/mixed/final-'+k+'.json',data)}
  f.mixed.receipts={}
  for(const row of bursts.cases)Object.assign(row,slot())
  const overload=add('overload',bursts).sha256
  const build=()=>({standalone:slot(),regular:slot()})
  add('builds',{pairs:[{...pair(build),commands:['standalone','regular']}]})
  for(const k of ['blood-shop','standalone-shop','blood-public','standalone-public'])add(k,compare(k.endsWith('-shop')))
  for(const k of ['soak-blood','soak-standalone','upgrade-blood-standalone','upgrade-standalone-blood']){
    add(k,{result:trial()})
  }
  f.live.reports=['soak-upgrade','soak-rollback'].map(key=>({
    key,sha256:write('live/'+key+'.json',{trial:{result:trial()}})
  }))
  const traces=f.storefront.inputs.traces={}
  for(const k of ['layout','page'])traces[k]=write('store/'+k+'.json',{interval:slot()})
  for(const k of ['blood','standalone']){
    const samples=[{wall:at},{wall:at+=10}]
    traces[k]=write('store/'+k+'.json',{runs:[{samples}]})
  }
  f.postgres.pairs=[pair(()=>({warmup:timed(),save:timed(),duplicate:timed()}))]
  f.retention.windows=[{warmup:timed(),rows:[timed()]}]
  const post=()=>({start:{wall:at},stop:{wall:at+=10}})
  const forms={groups:[{pairs:[pair(post)]}]}
  return {comparison,overload,forms}
}

test('check windows from raw reports, including optional form work',t=>{
  const dir=mkdtempSync(join(tmpdir(),'vessel-intervals-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const write=(name,data)=>{
    const file=join(dir,name)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,JSON.stringify(data))
    return digest(file)
  }
  const f=fixture()
  const {forms}=timedReports(write,f,{cases:[{}]})
  const run=()=>verifyWindows({rollout:join(dir,'grid'),series:join(dir,'live'),store:join(dir,'store')},f)
  assert.equal(run(),59)
  f.forms=forms
  assert.equal(run(),61)
  const start=forms.groups[0].pairs[0].B.start
  start.wall--
  assert.throws(run,/Overlapping measurements in postgres-retention and forms/)
  start.wall++
  const first=f.postgres.pairs[0]
  first.order='AB'
  assert.throws(run,/Overlapping or reversed/)
  first.order='BA'
  const warm=first.B.warmup.timing
  const original=warm.start
  delete warm.start
  assert.throws(run,/Invalid interval/)
  warm.start=original
  assert.equal(run(),61)
  const path='grid/mixed/final-blood-shop.json'
  const trace=JSON.parse(readFileSync(join(dir,path)))
  const opening=trace.result.pairs[0].B.checks.opening
  const update=()=>{f.mixed.receipts['blood-shop'].sha256=write(path,trace)}
  opening.start=new Date(Date.parse(opening.start)-1).toISOString()
  update()
  assert.throws(run,/Overlapping measurements in builds and blood-shop/)
  delete trace.result.pairs[0].B.checks.opening
  update()
  assert.throws(run,/Missing first visit for blood-shop/)
  opening.start=new Date(Date.parse(opening.start)+1).toISOString()
  trace.result.pairs[0].B.checks.opening=opening
  update()
  assert.equal(run(),61)
  write('live/soak-rollback.json',{})
  assert.throws(run,/Different trace/)
})

test('The command rechecks every report and distinguishes a block from bad evidence',t=>{
  const dir=mkdtempSync(join(tmpdir(),'vessel-review-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const write=(name,data)=>{
    const file=join(dir,name)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,typeof data==='string'?data:JSON.stringify(data))
    return digest(file)
  }
  const f=fixture()
  const previous=write('previous.tgz','test control')
  const {commit}=f.proof
  const receipt=write('.work/npm-release/receipt.json',{commit,release:{version:'test',framework:{integrity:'B'}}})
  const bursts=overloadFixture()
  const trace='grid/mixed/final-overload.json'
  const {comparison,overload}=timedReports(write,f,bursts)
  const full=write('grid/mixed/summary.json',f.mixed)
  f.rollout.measured={full,live:comparison}
  f.rollout.receipt=receipt
  Object.assign(f.live.inputs,{previous,receipt,comparison})
  Object.assign(f.storefront.inputs,{previous,receipt})
  f.storefront.byEngine.blood.investigate.push('page/1/cpuUs')
  write('grid/verdict.json',f.rollout)
  write('live/index.json',f.live)
  write('store/budget.json',f.storefront)
  write('compare.json',{comparison:f.postgres})
  write('retention.json',{load:f.retention})
  // Only the verifier process boundary is stubbed here. A real run uses
  // the scripts from the tested, pinned candidate checkout.
  write('.github/scripts/release-receipt.mjs','if(process.env.RECEIPT_DIGEST!=="'+receipt+'") throw Error()')
  write('tests/production/beta.mjs','if(!process.argv.includes("--check")) throw Error()')
  write('tests/production/live-series.mjs','if(!process.argv.includes("--soak")) throw Error()')
  write('tests/production/postgres.mjs','if(!process.argv.includes("--check")) throw Error()')
  // Rebuild the two apps in the stub checkout. Make the generated ID
  // depend on the SDK and on the presence of the retention sampler.
  write('.work/npm-release/manifest.json',{version:'new',framework:{integrity:'B'}})
  write('tests/fixture/tsconfig.json',{})
  write('tests/production/postgres/page.tsx','app')
  write('tests/production/postgres/pool.server.ts','pool')
  write('tests/production/postgres/sample.ts','timer')
  write('tests/production/postgres/package.json',{dependencies:{pg:'pinned'}})
  write('tests/production/postgres/node_modules/pg/index.js','pg')
  write('tests/test-sdk.mjs',`
    import {mkdirSync,writeFileSync} from 'node:fs'
    export const websiteSDK=()=>({manifest:{version:'old',framework:{integrity:'A'}}})
    export function testSDK(app,prior){
      mkdirSync(app,{recursive:true})
      writeFileSync(app+'/package.json','{}')
      return prior?'old':'new'
    }
  `)
  write('tests/support.mjs',`
    import {mkdirSync,writeFileSync,readFileSync} from 'node:fs'
    export function build(app,env,binary){
      const contents=readFileSync(app+'/app/picks/pool.server.ts','utf8')
      const id=(contents.includes('timer')?(binary==='old'?'c':'d'):(binary==='old'?'a':'b')).repeat(16)
      mkdirSync(app+'/.vessel/build',{recursive:true})
      writeFileSync(app+'/.vessel/build/manifest.json',JSON.stringify({id}))
    }
  `)
  const budget='tests/production/storefront/budget.mjs'
  write(budget,'process.exitCode=1')
  const script=join(import.meta.dirname,'production/performance.mjs')
  const call=(status,...args)=>{
    const result=spawnSync(process.execPath,[script,'--from','previous.tgz','--checkout','.',
      '--receipt',receipt,'--rollout','grid','--live','live','--storefront','store',
      '--postgres','compare.json','--retention','retention.json',...args],{cwd:dir,encoding:'utf8'})
    assert.equal(result.status,status,result.stdout+result.stderr)
  }
  call(1,'--output','result.json')
  const saved=json(join(dir,'result.json'))
  assert.equal(saved.qualifies,false)
  assert.deepEqual(saved.decisions.default.blocked,['storefront/page/1/cpuUs'])
  for(const key of ['standalone','standaloneLive']){
    assert(saved.decisions[key].blocked.includes('completed/rps'),'A fast rejection cannot replace a successful read')
    assert(saved.decisions[key].blocked.includes('completed/count'))
  }
  assert.equal(saved.proof.overload,overload)
  assert.equal(saved.completed.standalone.rps.deltaPct,-10)
  call(1,'--check','result.json')
  // All individual outcomes and package IDs are unchanged. Start the
  // retention load a millisecond before the comparison has finished.
  const overlap=structuredClone(f.retention)
  const warm=overlap.windows[0].warmup.timing
  warm.start=new Date(Date.parse(warm.start)-1).toISOString()
  write('retention.json',{load:overlap})
  call(2,'--output','overlap.json')
  assert(!existsSync(join(dir,'overlap.json')))
  write('retention.json',{load:f.retention})
  write(trace,{...bursts,unexpected:true})
  call(2,'--output','changed.json')
  assert(!existsSync(join(dir,'changed.json')))
  write(trace,bursts)
  // Syntactically valid but incorrect IDs must fail on the first review
  // too. Neither swapping the trials nor changing one build is valid.
  for(const side of ['previous','candidate']){
    for(const [file,type,name] of [['compare.json','postgres','comparison'],['retention.json','retention','load']]){
      const wrong=structuredClone(f[type])
      wrong.pins[side].build='f'.repeat(16)
      write(file,{[name]:wrong})
      call(2,'--output','invalid.json')
      call(2,'--check','result.json')
      assert(!existsSync(join(dir,'invalid.json')))
      write(file,{[name]:f[type]})
    }
  }
  write(budget,'throw Error("incomplete budget")')
  call(2,'--output','invalid.json')
  assert(!existsSync(join(dir,'invalid.json')))
  write(budget,'process.exitCode=1')
  write('compare.json',{comparison:f.postgres,extra:true})
  call(2,'--check','result.json')
})
