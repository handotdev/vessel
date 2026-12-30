import assert from 'node:assert/strict'
import test from 'node:test'
import {assignSlots,livePlan,matchLiveBuilds} from './production/live-slots.mjs'

const releases={
  A:{version:'prior',sdk:'old',id:'original',embeddedId:'unused-old'},
  B:{version:'current',sdk:'new',id:'unused-new',embeddedId:'live',executable:'exact',
    verified:{verified:true,build:'live',sha256:'exact',prerendered:0,prerenderDisabled:true}}
}
const builds={A:{...releases.A,name:'A',app:'regular'},B:{...releases.B,name:'B',exe:'isolated'}}
const old={release:'A',version:'prior',engine:'blood',build:'original'}
const current={release:'B',version:'current',engine:'standalone',build:'live',executable:'exact'}

for(const direction of ['upgrade','rollback'])for(const mode of ['pilot','soak']){
  test(mode+' holds the correct replica during '+direction,()=>{
    const {slots,config}=livePlan(releases,mode,direction)
    const upgrade=direction==='upgrade'
    assert.deepEqual(slots,upgrade?{A:old,B:current}:{A:current,B:old})
    assert.equal(config.engine,slots.A.engine)
    assert.equal(config.peer,slots.B.engine)
    const active=assignSlots(builds,slots)
    const latest=active[upgrade?'B':'A'],before=active[upgrade?'A':'B']
    assert.equal(active.A.name,'A')
    assert.equal(active.B.name,'B')
    assert.equal(latest.id,'live')
    assert.equal(latest.exe,'isolated')
    assert.equal(before.id,'original')
    assert.equal(before.app,'regular')
    assert.equal(builds.B.id,'unused-new')
    assert.equal(config.seconds*config.rate,mode==='soak'?1152000:1600)
    assert.equal(config.cycles,mode==='soak'?120:2)
    assert.equal(config.users,mode==='soak'?10000:64)
    assert.throws(()=>assignSlots({...builds,A:{...builds.A,id:'other'}},slots))
    assert.throws(()=>assignSlots({...builds,B:{...builds.B,embeddedId:'other'}},slots))
  })
}

test('existing browser and rollback receipts keep their original assignment',()=>{
  assert.deepEqual(livePlan(releases,'browser'),{direction:'upgrade',slots:{A:old,B:current},config:undefined})
  for(const mode of ['pilot','soak'])
    assert.deepEqual(livePlan(releases,mode),livePlan(releases,mode,'rollback'))
  assert.throws(()=>livePlan(releases,'browser','rollback'),/standalone writer/)
  assert.throws(()=>livePlan(releases,'soak','unknown'),/Choose upgrade/)
})
test('a snapshot, wrong live binary or repeated SDK cannot stand in for the transition',()=>{
  for(const alter of [r=>r.B.verified.verified=false,r=>r.B.verified.prerenderDisabled=false,
    r=>r.B.verified.prerendered=1,r=>r.B.verified.build='unused-new',r=>r.B.executable='another',
    r=>r.A.sdk=r.B.sdk,r=>r.A.id='live']){
    const changed=structuredClone(releases)
    alter(changed)
    for(const direction of ['upgrade','rollback'])
      assert.throws(()=>livePlan(changed,'soak',direction),assert.AssertionError,String(alter))
  }
})

test('the repeat-save check reserves on the old app and commits the third write after rollback',()=>{
  const plan=livePlan(releases,'saves')
  assert.deepEqual(plan.slots,{A:old,B:current})
  assert.equal(plan.direction,'upgrade')
  assert.deepEqual(plan.config,{mode:'saves',users:512,rate:128,limit:48})
  assert.throws(()=>livePlan(releases,'saves','rollback'),/standalone writer/)
  assert.throws(()=>livePlan({...releases,B:{...releases.B,executable:'other'}},'saves'))
})

test('match the measured live and regular builds before using a demo or a rollout result',()=>{
  const measured={node:'v22',target:'darwin-arm64',runtime:{integrity:'old'},live:{source:'route'},
    builds:structuredClone(releases)}
  const rebuilt=structuredClone(measured)
  rebuilt.builds.A.buildMs=120
  rebuilt.builds.B.regularBuildMs=327
  matchLiveBuilds(measured,rebuilt)
  for(const change of [
    r=>r.node='other',r=>r.target='linux-x64',r=>r.runtime.integrity='new',
    r=>r.live.source='different',r=>r.builds.A.id='other',r=>r.builds.B.sdk='other',
    r=>r.builds.B.verified.prerenderDisabled=false,r=>r.builds.B.executable='other',
    r=>r.builds.B.embeddedId='other',r=>r.builds.B.jsWire=42
  ]){
    const bad=structuredClone(rebuilt)
    change(bad)
    assert.throws(()=>matchLiveBuilds(measured,bad),assert.AssertionError,String(change))
  }
})

test('large save rehearsals enforce all four writes for 10000 visitors on the same pair',()=>{
  const small=livePlan(releases,'saves')
  const full=livePlan(releases,'saves',undefined,true)
  assert.deepEqual(full.slots,small.slots)
  assert.deepEqual(small.config,{mode:'saves',users:512,rate:128,limit:48})
  assert.deepEqual(full.config,{mode:'saves',users:10000,rate:320,limit:64})
  assert.throws(()=>livePlan(releases,'saves','rollback',true),/standalone writer/)
  for(const mode of ['browser','pilot','soak'])
    assert.throws(()=>livePlan(releases,mode,undefined,true),/only with saves/)
})
