// Inspect the trusted producer files. The operator only returns JSON and
// checksums. The runner cannot attest to the physical machine by itself.
import assert from 'node:assert/strict'
import {lstatSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {parseArgs} from 'node:util'
import {inspect, fileHash, plans} from './run-x64.mjs'
import {verifyReturned} from './returned.mjs'

export function checkMachine(run,release){
  assert.equal(run.archive,undefined,'Docker evidence is separate')
  assert.equal(run.image,undefined)
  assert.deepEqual(run.host,release.host,'Different test machine or revision')
  assert.equal(run.host.node,'v22.24.0')
  assert.equal(run.host.arch,'x64')
  assert.equal(run.host.os,'linux')
  assert.ok(run.host.cpu?.trim())
  assert.doesNotMatch(run.host.cpu,/virtualapple|rosetta|aarch64|qemu|fex-emu/i)
  assert.equal(run.glibc,release.glibc)
  assert.match(run.glibc,/^glibc /)
  assert.equal(run.machine,'x86_64')
  assert.deepEqual(run.markers,[])
}

export function timeline(reports){
  let end=0,requests=0
  function append({warmup,measured}){
    for(const phase of [warmup,measured]){
      const begin=Date.parse(phase.start)
      assert.ok(begin>=end&&phase.wallMs>0,'Missing or overlapping measurements')
      end=begin+phase.wallMs
      requests+=phase.total
    }
  }
  for(const {outcome} of reports.release.soaks)append(outcome)
  for(const plan of plans.slice(1))
    for(const {readings} of reports[plan].measurements)
      for(const pair of readings.pairs)for(const name of pair.order)append(pair[name])
  return requests
}

export function review(folder,dir,fingerprint){
  assert.equal(fileHash(join(folder,'SHA256SUMS')),fingerprint,'Use the original handoff fingerprint')
  const rows=inspect(folder)
  const results={},checks={}
  let lines=''
  for(const row of rows){
    const {plan}=row
    const name=plan+'.json',path=join(dir,name)
    const info=lstatSync(path)
    assert.ok(info.isFile()&&info.size>0&&info.size<=64<<20,'Unexpected receipt')
    lines+=fileHash(path)+'  '+name+'\n'
    const report=results[plan]=JSON.parse(readFileSync(path,'utf8'))
    checkMachine(report,results.release)
    checks[plan]=verifyReturned(row,report,plan==='release'?'native-x64':plan)
  }
  const index=join(dir,'SHA256SUMS')
  assert.ok(lstatSync(index).isFile())
  assert.equal(readFileSync(index,'utf8'),lines,'Incomplete or changed results')
  const blocks=Object.entries(checks).flatMap(([plan,check])=>check.blocked.map(key=>plan+'/'+key))
  return {commit:results.release.host.commit,host:results.release.host,
    measuredAndWarmup:timeline(results),checks,blocks,
    next:'Review the operator confirmation, the local gate and the intended deployment separately.'}
}

if(import.meta.main){
  const {values:{kits,dir,fingerprint}}=parseArgs({options:{
    kits:{type:'string'},dir:{type:'string'},fingerprint:{type:'string'}
  }})
  assert.ok(kits&&dir&&fingerprint,'Use --kits <original directory> --dir <returned reports> --fingerprint <original SHA256SUMS digest>')
  const decision=review(kits,dir,fingerprint)
  console.log(JSON.stringify(decision,null,2))
  if(decision.blocks.length)process.exitCode=1
}
