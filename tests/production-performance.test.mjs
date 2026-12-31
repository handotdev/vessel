import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { digest, json } from './support.mjs'
import { decisions, verifyExit } from './production/performance.mjs'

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
  const full=write('grid/mixed/summary.json',f.mixed)
  const comparison=write('grid/live.json',{})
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
  call(1,'--check','result.json')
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
