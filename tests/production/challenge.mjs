// Check the release checker itself. Alter copies of completed reports one
// at a time. Even an original performance block has to reproduce its full
// summary before a different, invalid report can count as rejected.
import assert from 'node:assert/strict'
import {copyFileSync,existsSync,mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {parseArgs} from 'node:util'
import {digest,json,root} from '../support.mjs'

const {values:{dir,from}}=parseArgs({options:{dir:{type:'string'},from:{type:'string'}}})
assert.ok(dir&&from,'Supply --dir <completed mixed run> and --from <previous SDK archive>')
const base=resolve(dir),previous=resolve(from)
const summary=json(join(base,'summary.json'))
const files=readdirSync(base).filter(name=>/^final-.+\.json$/.test(name))
assert.equal(files.length,16,'Use a completed rehearsal with --mixed')
const variants=[
  ['chrome','missing WAL transition',r=>r.pressure[1].cold.before='wal'],
  ['chrome','unheld opening',r=>r.pressure[2].cold.completed++],
  ['firefox','one-sided burst',r=>r.pressure[0].bursts[0].sent=['A-standalone']],
  ['chrome','changed burst distribution',r=>r.pressure[1].bursts[1].timing.byWork.nativeForm.count--],
  ['chrome','dropped reservation',r=>r.pressure[2].checks.preparedSessions--],
  ['chrome','lost write under pressure',r=>r.pressure[2].checks.shopEffects--],
  ['webkit','busy writer at shutdown',r=>r.pressure[3].stopped[1].metrics.dbBusy++],
  ['chrome','omitted write deferrals',r=>delete r.pressure[0].stopped[1].metrics.dbWriteDeferrals],
  ['webkit','spinning writer',r=>r.pressure[3].stopped[1].metrics.dbWriteDeferrals=1000],
  ['chrome','blocked standalone shelf',r=>r.contention[0].shop.during.ms=201],
  ['chrome','omitted lock refusal',r=>r.contention[0].denied.pop()],
  ['firefox','created tables under a held writer',r=>r.contention[0].cold.tables++],
  ['chrome','late shelf read',r=>r.contention[1].shop.during.ms=1620],
  ['chrome','lost save during lock',r=>r.contention[2].shop.retained.picked=[]],
  ['chrome','replayed timed-out write',r=>r.contention[3].records.attempts.push('refused')],
  ['chrome','new icon request on worker loss',r=>r.browser.cases[0].iconRequests.push({method:'GET',status:404,posts:1})],
  ['chrome','missing old tab',r=>r.browser.cases.pop()],
  ['chrome','lost pending visit',r=>r.held[0].timing.sessionWait.count--],
  ['chrome','dependent request sent too early',r=>r.held[0].finished.reverse()],
  ['chrome','held save replayed',r=>r.held[1].checks.proxy.forwardedPosts++],
  ['chrome','POST counted twice',r=>r.browser.cases[0].proxy.forwardedPosts++],
  ['webkit','first commit shifted to the duplicate',r=>r.browser.cases[3].accountUpdates[0].commits=0],
  ['chrome','stale update on the withdrawn replica',r=>r.browser.cases[0].accountUpdates[2].reply.instance='B-blood'],
  ['firefox','account update forwarded twice',r=>r.browser.cases[1].accountUpdates[0].forwarded++],
  ['chrome','changed browser POST target',r=>r.browser.cases[0].writes[1]='/unexpected'],
  ['chrome','wrong validation destination',r=>r.browser.cases[1].expectedErrors[1][1]='/other'],
  ['chrome','missing old-tab readiness probe',r=>r.browser.cases[1].readinessRequests--],
  ['chrome','browser receipt credited a third engine',r=>r.browser.cases[0].proxy.engines['C-blood']=1],
  ['chrome','browser routing disagrees with reply',r=>r.browser.cases[0].proxy.routed['A-blood']--],
  ['chrome','unexpected successful form redirect',r=>{
    const s=r.browser.cases[0].proxy.statuses
    s[200]--
    s[303]++
  }],
  ['chrome','unexpected partial content in browser',r=>{
    const s=r.browser.cases[0].proxy.statuses
    s[200]--
    s[206]=1
  }],
  ['chrome','missing first write',r=>r.browser.first[0].effects--],
  ['chrome','lost first cookie',r=>r.browser.first[1].hadCookie=false],
  ['chrome','missing stale-account case',r=>r.browser.switches.pop()],
  ['chrome','missing concurrent tab case',r=>r.browser.tabs.pop()],
  ['firefox','late first page hid the acknowledged save',r=>r.browser.tabs.find(t=>!t.lost).latest=0],
  ['webkit','rollback hid interrupted save',r=>r.browser.tabs.find(t=>t.lost).rollback=0],
  ['chrome','a separate profile saw the saved record',r=>r.browser.tabs[0].second=1],
  ['firefox','late tab replayed the form',r=>r.browser.tabs[0].proxy.forwardedPosts++],
  ['webkit','unverified tab cookie replacement',r=>delete r.browser.tabs[0].overwritten],
  ['chrome','wrong engine handled a tab write',r=>r.browser.tabs.find(t=>!t.lost).posts[0].engine='unknown'],
  ['chrome','unverified cleanup of a late visit',r=>r.browser.tabs.find(t=>t.pruned).removed=0],
  ['webkit','expired shelf visible in its original tab',r=>r.browser.tabs.find(t=>t.pruned).expired=1],
  ['chrome','lost rollback commit',r=>r.faults[0].effects--],
  ['chrome','last slot double allocation',r=>r.shelves[0].lastSlot.status=[200,200]],
  ['chrome','wrong old SDK',r=>r.builds.A.sdk=r.builds.B.sdk],
  ...(json(join(base,'final-firefox.json')).browser.cases.some(r=>r.cancelledPreloads.length)?[
    ['firefox','new script length',r=>r.browser.cases.flatMap(k=>k.cancelledPreloads)[0].events[3].bytes++],
    ['firefox','aborted new document',r=>r.browser.cases.flatMap(k=>k.cancelledPreloads)[0].events[2].status=502],
  ]:[]),
  ['firefox','mismatched executable',r=>r.builds.B.executable='a'.repeat(64)],
  ['webkit','archive swap',r=>r.builds.B.runtime.integrity='other'],
  ['webkit','incomplete reply',r=>r.browser.cases[0].proxy.incomplete++],
  ['wire','unverified copied executable',r=>delete r.builds.B.verified],
  ['blood-shop','copied executable from other host',r=>r.builds.B.verified.hostSha256='other'],
  ['standalone-public','verified copy was built live',r=>r.builds.B.verified.prerenderDisabled=true],
  ['wire','incomplete browser visit',r=>r.samples.pop()],
  ['routing','missing response',r=>r.policies[0].servers[0].replies.pop()],
  ['routing','wrong status',r=>r.policies[0].servers[0].replies[0][4]=404],
  ['compat','wrong V8 host',r=>r.hostSha256='a'.repeat(64)],
  ['blood-shop','missing reserve tail',r=>delete r.result.pairs[4].B.checks.opening.tails],
  ['standalone-shop','missing warmup tail',r=>delete r.result.pairs[13].A.warmup.tails],
  ['blood-public','timings from another engine',r=>r.result.pairs[0].B.measured.tails.longest.service.instance='A-standalone'],
  ['standalone-public','swapped comparison type',r=>r.config.delivery='live'],
  ['standalone-public','unreported live build',r=>r.live={verified:true}],
  ['standalone-public','disabled snapshots',r=>{
    const c=r.result.pairs[0].B.checks
    c.live+=c.prerendered
    c.prerendered=0
  }],
  ['standalone-public','invented slow path',r=>r.result.pairs[3].B.measured.tails.slow.missing={count:1}],
  ['overload','missing recovery trial',r=>r.cases.pop()],
  ['overload','missing clock samples',r=>delete r.cases[0].samplingMs],
  ['overload','early idle measurement',r=>r.cases[0].idleMs=100],
  ['overload','inconsistent duration',r=>r.cases[0].wallMs++],
  ['overload','long clock read',r=>r.cases[102].samplingMs[1]=56.307],
  ['overload','alert never cleared',r=>r.cases[0].alert[1].firing=true],
  ['overload','omitted cache guidance',r=>r.cases.find(s=>s.name==='B').protectedRejects--],
  ['overload','different revision for overload',r=>r.machine.commit='1'.repeat(40)],
  ['builds','missing build revision',r=>delete r.machine.commit],
  ['builds','missing wall clock end',r=>delete r.pairs[0].A.regular.finish],
  ['builds','long clock read',r=>r.pairs[1].B.standalone.samplingMs[0]=10],
  ['blood-shop','lost journal entry',r=>r.result.pairs[3].B.checks.journal--],
  ['blood-shop','invented CPU metric',r=>r.result.pairs[2].B.metrics.cpuUsPerRequest++],
  ['blood-shop','hidden session delay',r=>delete r.result.pairs[3].A.measured.sessionWait],
  ['blood-shop','impossible p99.9',r=>r.result.pairs[2].B.measured.service.p999=0],
  ['blood-shop','missing p99.99',r=>delete r.result.pairs[1].A.warmup.scheduled.p9999],
  ['blood-shop','wrong warmup redirect count',r=>{
    const {warmup:w,measured:m}=r.result.pairs[4].A
    w.statuses[303]--
    w.statuses[200]++
    m.statuses[303]++
    m.statuses[200]--
  }],
  ['blood-shop','lost initial process',r=>r.result.pairs[4].B.before.pids=[]],
  ['blood-shop','impossible worker count on idle',r=>r.result.pairs[2].B.retention.retained.pids.push(-1)],
  ['blood-shop','negative before CPU',r=>{
    const {before,after,retention}=r.result.pairs[4].B
    const offset=before.cpuMs+1
    for(const entry of [before,after,retention.retained])entry.cpuMs-=offset
  }],
  ['blood-shop','fabricated negative resident memory',r=>r.result.pairs[1].B.before.rssMiB=-1],
  ['standalone-shop','wrong wait limit',r=>r.result.pairs[0].B.measured.limit=128],
  ['standalone-public','fractional concurrency',r=>r.result.pairs[0].A.measured.peak+=0.5],
  ['standalone-public','zero requests reached the proxy concurrently',r=>r.result.pairs[3].B.checks.proxy.peak=0],
  ['blood-public','decreasing CPU during cooldown',r=>r.result.pairs[3].B.retention.retained.cpuMs=0],
  ['soak-standalone','invented session delay',r=>r.result.measured.sessionWait={count:4,maxMs:3000,totalMs:15000}],
  ['standalone-shop','reordered releases',r=>r.result.pairs[4].order='BA'],
  ['standalone-public','missing pair',r=>r.result.pairs.pop()],
  ['blood-public','total latency revised',r=>r.result.pairs[4].A.measured.scheduled.p95++],
  ['soak-blood','missed reservation',r=>r.result.checks.preparedSessions--],
  ['soak-blood','missing pending POST',r=>r.result.observations[0].pending=0],
  ['soak-blood','negative idle fds',r=>r.result.retained.fds=-1],
  ['soak-blood','unusable memory sample',r=>r.result.observations[21].stable.rssMiB=-2],
  ['soak-standalone','lost memory samples',r=>r.result.observations.forEach(v=>delete v.stable.rssMiB)],
  ['soak-standalone','unaccounted worker exit',r=>r.result.observations[9].server.metrics.errors++],
  ['soak-standalone','overlapping setup and timed window',r=>r.result.measured.start=r.result.checks.opening.start],
  ['soak-standalone','reply completed before request began',r=>r.result.measured.delay.p99=r.result.measured.scheduled.max+1],
  ['soak-standalone','changed toolchain commit',r=>r.machine.commit='2'.repeat(40)],
  ['soak-standalone','lost shelf change',r=>r.result.checks.shopEffects--],
  ['soak-standalone','unreported peak queue',r=>r.result.measured.queuePeak=-1],
  ['upgrade-standalone-blood','short hour',r=>r.config.seconds=300],
  ['upgrade-standalone-blood','absent arrival clock',r=>delete r.result.measured.arrivalClock],
  ['upgrade-blood-standalone','missing cycle',r=>r.result.observations.pop()],
  ['upgrade-blood-standalone','missing standby CPU counter',r=>delete r.result.observations[40].stable.cpuMs],
  ['upgrade-standalone-blood','incorrect retained descriptor delta',r=>r.result.retainedFdDelta++],
  ['upgrade-blood-standalone','changed wall clock',r=>r.result.measured.wallMs+=1000],
]
const temp=mkdtempSync(join(tmpdir(),'vessel-receipts-'))
const output=join(temp,'result.json')
const run=()=>spawnSync(process.execPath,['tests/production/gate.mjs','--mixed','--dir',temp,'--from',previous,'--output',output],
  {encoding:'utf8',timeout:60000,cwd:root})
try{
  for(const name of files)copyFileSync(join(base,name),join(temp,name))
  const original=run()
  assert.ok(!original.error&&!original.signal&&existsSync(output),original.stderr)
  const blocked=Object.values(summary.engines).some(row=>row.blocked.length>0)||
    Object.values(summary.upgrades).some(row=>row.memoryReview)
  assert.equal(original.status,blocked?1:0)
  assert.ok(original.stdout.includes('External review'))
  assert.deepEqual(json(output),summary)
  console.log('Reproduced the complete summary',original.status,'exit, SHA-256',digest(output))
  rmSync(output)
  let rejected=0
  for(const [lane,detail,mutate] of variants){
    const name='final-'+lane+'.json'
    const copy=join(temp,name)
    const r=json(copy)
    const prior=JSON.stringify(r)
    mutate(r)
    const next=JSON.stringify(r)
    assert.ok(next!==prior,detail)
    writeFileSync(copy,next+'\n')
    const res=run()
    const caught=res.status===1&&!res.signal&&!res.error&&!existsSync(output)&&
      res.stderr.includes('AssertionError')&&!res.stdout.includes('External review')
    if(!caught)console.error('Unexpected result',lane,detail,res.status,res.signal,res.error?.message)
    if(existsSync(output))rmSync(output)
    if(caught)rejected++
    copyFileSync(join(base,name),copy)
  }
  console.log(rejected,'of',variants.length,'negative cases rejected')
  assert.equal(rejected,variants.length)
}finally{rmSync(temp,{recursive:true,force:true})}
