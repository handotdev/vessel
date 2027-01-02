import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { decide } from './production/beta.mjs'
import { prepare } from './production/lab.mjs'
import { paced } from './production/measure.mjs'
import { soak } from './production/soak.mjs'
import { checkTestSpace } from './production/space.mjs'

const key = 'VESSEL_TEST_MIN_FREE_MIB'
const config = { [key]:'128' }
const space = blocks => ({bsize:4096n,bavail:blocks,bfree:1000000n})
const low = {code:'ERR_VESSEL_TEST_SPACE',availableMiB:127,minimumMiB:128}

test('storage checks are opt-in and measure available blocks, including the boundary', () => {
  const never = () => assert.fail('unexpected filesystem access')
  checkTestSpace('unused','setup',{},never)
  for (const value of ['','0','-1','+1','2.5','1e6',' 35','1MiB','99999999999999999999'])
    assert.throws(() => checkTestSpace('unused','setup',{[key]:value},never),/VESSEL_TEST_MIN_FREE_MIB/)
  checkTestSpace('scratch','starting',config,(directory,options) => {
    assert.equal(directory,'scratch')
    assert.equal(options.bigint,true)
    return space(32768n)
  })
  assert.throws(() => checkTestSpace('/PRIVATE_PATH','rotation 9',config,() => space(32767n)),error => {
    assert.match(error.message,/rotation 9/)
    assert.doesNotMatch(error.message,/PRIVATE_PATH/)
    assert.deepEqual({...error},low)
    return true
  })
  const fault = Error('statfs failed')
  assert.throws(() => checkTestSpace('unused','setup',config,() => { throw fault }),e => e === fault)
})

test('an impossible floor stops before creating a run, preparing packages or opening a soak store', async t => {
  const before = process.env[key]
  t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before })
  process.env[key] = String(Number.MAX_SAFE_INTEGER)
  const home = mkdtempSync(join(tmpdir(),'vessel-space-'))
  t.after(() => rmSync(home,{recursive:true,force:true}))
  const dir = join(home,'unused')
  let calls = 0
  const blocked = {code:'ERR_VESSEL_TEST_SPACE'}
  assert.throws(() => decide({from:'missing',dir},()=>{ calls++ }),blocked)
  assert.equal(calls,0)
  assert.equal(existsSync(dir),false)
  assert.throws(() => prepare({from:'missing'}),blocked)
  await assert.rejects(soak({home},null,{},{seconds:12,cycles:2}),blocked)
})

test('stopping the arrival clock for storage still finishes and audits the issued prefix', async t => {
  const lines = []
  t.mock.method(console,'error',(...args) => lines.push(args))
  let issued = 0, finished = 0, audits = 0, release
  const active = new Promise(resolve => { release=resolve })
  // Even a stalled clock must not leave a test blocked inside send().
  const timeout = setTimeout(() => release(),5000)
  t.after(() => clearTimeout(timeout))
  await assert.rejects(paced({
    rate:100, total:200, limit:1,
    async send(n) {
      assert.equal(n,0)
      issued++
      await active
      finished++
      return {status:303,mode:'shopForm'}
    },
    tick() {
      if (issued) {
        release()
        checkTestSpace('scratch','withdrawing',config,() => space(32767n))
      }
    },
    reconcile() {
      assert.equal(finished,1)
      audits++
      return {verified:1,setup:0,submitted:1,executions:1,journal:0,shopEffects:1,statuses:{303:1},
        proxy:{completed:1,forwardedPosts:1}}
    }
  }),low)
  assert.deepEqual({issued,finished,audits},{issued:1,finished:1,audits:1})
  const stopped = JSON.parse(lines.find(([label])=>label==='Stopped arrivals')[1])
  assert.equal(stopped.issued,1)
  assert.equal(stopped.completed,1)
  assert.equal(stopped.unverified,0)
  assert.equal(stopped.reconciliation,'verified')
})
