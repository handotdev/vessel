// Reconcile a returned hardware report against the *local* archive. The
// digest binds the fixture. The operator must still attest to the machine.
import assert from 'node:assert/strict'
import { engines, verifyComparison, verifyLiveComparison, verifyPilot, verifySoak } from './audit.mjs'
import { verifyContention } from './contention.mjs'
import { verifyPressure } from './pressure.mjs'
import { verifyFirst, verifyResilience } from './resilience.mjs'

export function verifyReturned({record,digest,archive},receipt,expect){
  assert.ok(['short','hours','native-x64','shop','public','live'].includes(expect),'Choose an explicit test plan')
  const {target,builds,version,compare}=record
  const {host,full,upgrade,soaks,measurements,nativeVerified}=receipt
  const native=expect==='native-x64'
  assert.equal(full,expect==='hours'||native,'Wrong duration for requested plan')
  assert.equal(receipt.diagnostic,undefined,'A diagnostic cannot qualify a build')
  assert.equal(receipt.probes,undefined)
  assert.equal(receipt.manifest,digest,'Wrong kit manifest')
  assert.equal(receipt.target,target)
  assert.equal(host.commit,version)
  assert.equal(host.os,'linux')
  assert.equal(target,'linux-'+host.arch)
  assert.ok(['linux-arm64','linux-x64'].includes(target))
  assert.equal(receipt.verifiedFiles,Object.keys(record.members).length)
  assert.deepEqual(receipt.builds,builds)
  assert.notEqual(builds.previous.sdk,builds.new.sdk)
  assert.equal(receipt.compare,compare)
  const live=compare==='live'
  assert.equal(!!record.live,live)
  assert.deepEqual(receipt.live,record.live)
  if(receipt.archive!==undefined){
    assert.equal(receipt.archive,archive)
    assert.equal(receipt.extraFileRejected,true)
    assert.equal(receipt.changedFileRejected,true)
    assert.ok(!native,'A Docker rehearsal cannot certify hardware')
  }
  if(native){
    assert.equal(target,'linux-x64','Wrong target for native x64')
    assert.equal(host.node,'v22.24.0')
    assert.equal(receipt.machine,'x86_64')
    assert.match(receipt.glibc,/^glibc /)
    assert.doesNotMatch(host.cpu,/virtualapple|rosetta|aarch64|qemu/i,'Translated CPU')
    assert.deepEqual(receipt.markers,[],'Translation markers in process')
  }
  const blocked=[]
  const note={target,expect,version,archive,nativeVerified,blocked}
  if(compare){
    assert.equal(expect,compare)
    assert.deepEqual(upgrade,[])
    assert.deepEqual(soaks,[])
    assert.deepEqual(measurements.map(m=>m.config.engine),live?['standalone']:engines)
    for(const {config,readings,summary} of measurements){
      const {engine}=config
      const pair={A:builds.previous,B:builds.new}
      const report={target,live:record.live,config,result:readings,builds:pair}
      const checked=live?verifyLiveComparison(report):verifyComparison(report,engine,compare)
      assert.deepEqual(checked,summary)
      for(const field of checked.consistent)blocked.push(engine+' '+field)
    }
  }else{
    assert.ok(full||expect==='short')
    assert.equal(measurements,undefined)
    note.pressure=verifyPressure(receipt.pressure,builds.previous)
    assert.equal(builds.stable.sdk,builds.new.sdk)
    assert.notEqual(builds.stable.id,builds.new.id)
    assert.deepEqual(upgrade.map(u=>u.engine),engines)
    verifyResilience({faults:upgrade.map(u=>u.failures),operator:upgrade.map(u=>u.backup),races:receipt.races})
    note.contention=verifyContention(receipt.contention,builds.previous)
    note.first=verifyFirst(receipt.first,receipt.shelves)
    assert.deepEqual(soaks.map(s=>s.config.engine),engines)
    note.verified=0
    for(const [i,{config,outcome,summary}] of soaks.entries()){
      const engine=engines[i]
      const run={config,result:outcome}
      if(full){
        assert.deepEqual(config,{mode:'soak',mix:'shop',engine,peer:engine,rate:320,
          users:10000,seconds:3600,warm:5,cycles:120,limit:64,cooldown:12})
        const checked=verifySoak(run,engine)
        assert.deepEqual(checked,summary)
        if(checked.memoryReview)blocked.push(engine+' retained memory')
      }else{
        verifyPilot(run,engine,engines[1-i])
        assert.equal(summary,undefined)
      }
      note.verified+=outcome.checks.verified
    }
  }
  assert.equal(receipt.passed,blocked.length===0)
  assert.equal(nativeVerified,native&&!blocked.length)
  if(receipt.archive!==undefined)assert.equal(receipt.exit,blocked.length?1:0)
  return note
}
