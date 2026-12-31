// This runner is copied into the native hardware kit. It needs no npm
// installation. The controller and regular replica use Node. The test
// executable runs alone with an empty PATH in a separate directory.
import assert from 'node:assert/strict'
import { liveOnlyBaseline } from './baseline.mjs'
import { execFileSync } from 'node:child_process'
import { accessSync, constants, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { digest, json, root, text } from '../support.mjs'
import { certificate } from './proxy.mjs'
import { faults } from './faults.mjs'
import { firstSaves } from './first-save.mjs'
import { shelves } from './shelves.mjs'
import { contention } from './contention.mjs'
import { pressure } from './pressure.mjs'
import { races } from './races.mjs'
import { operator } from './operator.mjs'
import { meter } from './measure.mjs'
import { soak } from './soak.mjs'
import { engines, verifyComparison, verifyLiveComparison, verifySoak } from './audit.mjs'
import { candidateControl, compare } from './compare.mjs'

const {values}=parseArgs({options:{
  rehearse:{type:'boolean'},soak:{type:'boolean'},'confirm-native-x64':{type:'boolean'},output:{type:'string'},
  'test-tls':{type:'string'},diagnose:{type:'string'}
}})
const native=Boolean(values['confirm-native-x64'])
assert.notEqual(Boolean(values.rehearse),native,'Choose --rehearse or --confirm-native-x64')
if(values.soak)assert.ok(values.rehearse,'Native validation always runs both hours. Use --rehearse --soak for a non-certifying run.')
const full=native||Boolean(values.soak)
assert.ok(values.output,'Choose a new --output file outside the kit')
// Fail before two hours of traffic. Still use exclusive creation later
// so a second run cannot replace a result that arrived in the meantime.
assert.ok(!lstatSync(values.output,{throwIfNoEntry:false}),'The --output path already exists')
const directory=realpathSync(dirname(resolve(values.output)))
const source=realpathSync(root)
assert.ok(directory!==source&&!directory.startsWith(source+'/'),'Choose an output directory outside the kit')
accessSync(directory,constants.W_OK|constants.X_OK)
const target=process.platform+'-'+process.arch
const manifest=join(root,'manifest.json')
const record=json(manifest)
assert.equal(target,record.target)
assert.ok([undefined,'shop','public','live'].includes(record.compare))
const live=record.compare==='live'
assert.equal(!!record.live,live)
if(record.compare)assert.ok(!full,'A comparison-only kit cannot qualify a release or run the two soaks')
if(values.diagnose!==undefined)
  assert.ok(record.compare==='public'&&engines.includes(values.diagnose),'Use a public comparison kit and select blood or standalone')
assert.equal(process.platform,'linux')
assert.ok(process.getuid()!==0,'Run as an ordinary user')
const cpu=text('/proc/cpuinfo').toLowerCase()
const maps=text('/proc/self/maps').toLowerCase()
const markers=['virtualapple','rosetta','qemu','fex-emu','aarch64','armv8'].filter(s=>cpu.includes(s)||maps.includes(s))
const glibc=execFileSync('getconf',['GNU_LIBC_VERSION'],{encoding:'utf8'}).trim()
const machine=execFileSync('uname',['-m'],{encoding:'utf8'}).trim()
if(native){
  assert.equal(process.version,'v22.24.0','Use the Node version required by the release check')
  assert.equal(target,'linux-x64')
  assert.equal(machine,'x86_64')
  assert.ok(/vendor_id\s*:\s*(genuineintel|authenticamd)/.test(cpu),'No recognized x86 CPU. Use --rehearse.')
  assert.deepEqual(markers,[],'Translated runs cannot qualify native x64')
  assert.equal(values['test-tls'],undefined)
  assert.match(glibc,/^glibc /)
}

const fileNames=[]
function check(folder=''){
  for(const entry of readdirSync(join(root,folder),{withFileTypes:true})){
    const name=join(folder,entry.name)
    if(name==='manifest.json')continue
    if(entry.isDirectory()){check(name);continue}
    assert.ok(entry.isFile(),name)
    assert.equal(digest(join(root,name)),record.members[name],name)
    fileNames.push(name)
  }
}
check()
assert.deepEqual(fileNames.sort(),Object.keys(record.members).sort())

const home=mkdtempSync(join(tmpdir(),'vessel-native-'))
const env={HOME:home,PATH:process.env.PATH,CI:'true',NODE_ENV:'production'}
function stage(label,assets){
  const info=record.builds[label]
  const app=join(root,label,'regular')
  const isolated=join(root,label,'isolated')
  const exe=join(isolated,'shop')
  const cli=join(app,'node_modules/vessel-react/bin')
  assert.equal(digest(join(cli,'vessel-'+target)),info.listener)
  assert.deepEqual(readdirSync(isolated),['shop'])
  assert.equal(digest(exe),info.executable)
  assert.equal(json(join(cli,'../package.json')).version,info.version)
  const build=join(app,'.vessel/build')
  const report=json(join(build,'manifest.json'))
  assert.equal(report.id,info.id)
  if(live||(record.compare==='public'&&label==='previous'&&liveOnlyBaseline(info)))
    assert.notEqual(info.id,info.embeddedId) // Only the regular build prerenders here.
  else assert.equal(info.id,info.embeddedId)
  for(const entry of report.assets){
    if(entry.kind!=='asset')continue
    const bytes=readFileSync(join(build,entry.file))
    if(assets.has(entry.path))assert.deepEqual(bytes,assets.get(entry.path).bytes)
    assets.set(entry.path,{type:entry.type,bytes})
  }
  return {...info,app,bin:join(cli,'vessel.mjs'),isolated,exe,env}
}
function fixtures(previous){
  const assets=new Map()
  const builds={A:stage(previous?'previous':'stable',assets),B:stage('new',assets)}
  return {home,assets,builds,report:{builds,live:record.live}}
}

async function diagnostics(lab,tls,perf,result){
  const engine=values.diagnose
  const probes=[]
  for(const mode of ['profile','control']){
    const config={mode,engine,peer:engine,mix:'public',probe:'html-first',rounds:16,seconds:16,
      rate:800,warm:4,users:640,limit:64,idle:11}
    const run=mode==='control'?candidateControl:compare
    const readings=await run(lab,tls,perf,config)
    const a=mode==='control'?'new':'previous'
    const builds=[a,'new'].map(label=>record.builds[label])
    assert.equal(builds[0].sdk===builds[1].sdk,mode==='control')
    const metric=readings.summary['privateHtml/scheduled/p50']
    console.log('Signed HTML',engine,mode,JSON.stringify(metric))
    probes.push({config,builds,readings})
  }
  // Completing the probes establishes no performance threshold. Keep
  // the actual release comparison and its decision separate.
  writeFileSync(values.output,JSON.stringify({...result,diagnostic:engine,probes,full:false,
    passed:true,nativeVerified:false,qualifies:false},null,2)+'\n',{flag:'wx'})
}

async function comparisons(lab,tls,perf,result){
  result.compare=record.compare
  result.measurements=[]
  if(live)result.live=record.live
  for(const engine of live?['standalone']:engines){
    const config={mode:'compare',engine,peer:engine,mix:live?'public':record.compare,rounds:16,seconds:16,
      rate:800,warm:4,users:640,limit:64,idle:11,...(live&&{delivery:'live'})}
    const readings=await compare(lab,tls,perf,config)
    const builds={A:record.builds.previous,B:record.builds.new}
    const report={target,live:record.live,builds,config,result:readings}
    const summary=live?verifyLiveComparison(report):verifyComparison(report,engine,record.compare)
    result.measurements.push({config,readings,summary})
    console.log('Checked',engine,record.compare,JSON.stringify({blocked:summary.consistent,review:summary.investigate}))
  }
  const passed=result.measurements.every(row=>!row.summary.consistent.length)
  writeFileSync(values.output,JSON.stringify({...result,full:false,passed,nativeVerified:false},null,2)+'\n',{flag:'wx'})
  assert.ok(passed,'Check the repeatable performance changes in the comparison report')
}

async function rehearsals(upgrade,tls,perf,result){
  for(const engine of engines){
    const failures=await faults(upgrade,tls,engine)
    const backup=await operator(upgrade,tls,engine)
    result.upgrade.push({engine,failures,backup})
    console.log('Confirmed',engine,'worker loss, reconciliation, backup and rollback')
  }
  result.contention=await contention(upgrade,tls)
  result.pressure=await pressure(upgrade,tls)
  result.races=await races(upgrade,tls)
  result.shelves=await shelves(upgrade,tls)
  result.first=await firstSaves(upgrade,tls)
  const candidate=fixtures(false)
  const settings=full?{rate:320,users:10000,seconds:3600,warm:5,cycles:120,limit:64,cooldown:12}:
    {rate:80,users:64,seconds:20,warm:2,cycles:2,limit:16,cooldown:12}
  for(const engine of engines){
    const config={mode:'soak',mix:'shop',...settings,engine,peer:full?engine:engine==='blood'?'standalone':'blood'}
    const outcome=await soak(candidate,tls,perf,config)
    const summary=full?verifySoak({config,result:outcome},engine):undefined
    result.soaks.push({config,outcome,summary})
    console.log('Confirmed',engine,outcome.measured.total,'timed requests and',outcome.checks.submitted,'submissions')
  }
  const passed=!result.soaks.some(row=>row.summary?.memoryReview)
  writeFileSync(values.output,JSON.stringify({...result,full,passed,nativeVerified:native&&passed},null,2)+'\n',{flag:'wx'})
  assert.ok(passed,'Investigate retained memory growth before qualification')
  console.log('Verified',target,'nativeVerified',native)
}

try{
  // For a network-disabled test container with no openssl tool, the
  // controller can supply a disposable certificate over the input pipe.
  const fixture=values['test-tls']
  const tls=fixture?{cert:readFileSync(join(fixture,'cert')),key:readFileSync(join(fixture,'key'))}:certificate(home)
  const perf=meter(home,record.version)
  const result={target,glibc,machine,markers,host:perf.machine,manifest:digest(manifest),
    verifiedFiles:fileNames.length,builds:record.builds,upgrade:[],soaks:[]}
  const run=values.diagnose?diagnostics:record.compare?comparisons:rehearsals
  await run(fixtures(true),tls,perf,result)
}finally{rmSync(home,{recursive:true,force:true})}
