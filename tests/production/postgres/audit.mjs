// Check a saved full run on the host. Pilots and summaries alone cannot
// qualify a database workload. The live journal checks stay in the driver.
import assert from 'node:assert/strict'
import { timings } from '../audit.mjs'
import { paired } from '../compare.mjs'
import { round } from '../measure.mjs'

const sessions=10000,config={rate:400,limit:64}
const keys=['A','B']

function responses(stats,routed,statuses,posts){
  const requests=Object.values(routed).reduce((n,value)=>n+value,0)
  for(const k of ['requests','completed','forwarded'])assert.equal(stats[k],requests)
  for(const k of ['posts','forwardedPosts'])assert.equal(stats[k],posts)
  for(const k of ['wrongEngine','incomplete','failed','assets'])assert.equal(stats[k],0)
  assert.deepEqual(stats.routed,routed)
  assert.deepEqual(stats.engines,routed)
  assert.deepEqual(stats.statuses,statuses)
}

function batch(record,mode,total,statuses){
  const {timing}=record
  timings(timing,config,total/config.rate)
  assert.deepEqual(timing.statuses,statuses)
  assert.deepEqual(timing.byWork,{[mode]:timing.scheduled})
}

function checkUpgrade(result,retention){
  const windows=retention?result.windows:[result]
  assert.deepEqual(windows.map(w=>w.first),retention?['A','B','B','A']:['A'])
  const n=windows.length*sessions
  assert.equal(result.identities,n)
  assert.equal(result.expired,n/10)
  assert.equal(result.migrations,3)
  assert.equal(result.effects,3*n)
  assert.equal(result.actions,6*n)
  assert.equal(result.submitted,6*n)
  assert.equal(result.openConnections,0)
  const routed={'shop-A':0,'shop-B':0},posts={A:0,B:0}
  for(const [index,w] of windows.entries()){
    const a=w.first,b=a==='A'?'B':'A'
    assert.equal(w.number,index+1)
    const steps=[['warm','AB'],['initial',a],['save',a,303],['afterUpgrade',b],['duplicate',b],
      ['stale','AB',422],['switched','AB',409],['saveAgain',b],['rollback',a],['lastSave','AB'],['final',a]]
    const rows=[w.warmup,...w.rows]
    assert.equal(rows.length,steps.length)
    for(const [i,[mode,who,status=200]] of steps.entries()){
      const row=rows[i],total=i?sessions:400
      assert.equal(row.mode,mode)
      batch(row,mode,total,mode==='final'?{200:9000,401:1000}:{[status]:total})
      const counts={}
      for(const key of who){
        counts[key]=total/who.length
        routed['shop-'+key]+=counts[key]
        if(['save','duplicate','stale','switched','saveAgain','lastSave'].includes(mode))posts[key]+=counts[key]
      }
      assert.deepEqual(row.counts,counts)
    }
    assert.deepEqual(w.submissions,posts)
    assert.deepEqual(w.changes.map(c=>c.name),[...index?[]:['migrate'],'drop'+a,'drop'+b])
    for(const change of w.changes){
      assert.ok(change.before>0&&change.before<=change.after&&change.after<sessions)
      if(change.name==='migrate')assert.equal(change.version,3)
      else for(const k of ['dropped','reconnected'])assert.ok(change[k]>=1&&change[k]<=3)
    }
    for(const [sample,ms] of [[w.idle,12000],[w.settled,60000]]){
      assert.ok(sample.afterMs>=ms-2)
      assert.equal(sample.poolConnections,0)
      for(const key of keys){
        const reading=sample[key]
        assert.deepEqual(reading.pids,windows[0].warm[key].pids)
        assert.ok(reading.fds>0&&reading.fds<=w.warm[key].fds+3)
        if(retention){
          const last=result.processes[key].memory.findLast(s=>s.at<=sample.at)
          assert.deepEqual(reading.renderer,last)
          assert.ok(sample.at-last.at<4000)
          assert.equal(last.submissions,posts[key])
          assert.equal(last.queued,0)
        }
      }
    }
  }
  responses(result.stats,routed,{200:n*69/10+windows.length*400,303:n,401:n/10,409:n,422:n},6*n)
  for(const key of keys){
    assert.equal(result.processes[key].submissions,posts[key])
    assert.equal(result.processes[key].actions,posts[key])
  }
  return {sessions:n,requests:result.stats.requests,actions:result.actions,effects:result.effects}
}

function checkPairs(trial){
  assert.equal(trial.warm,1600)
  assert.equal(trial.pairs.length,16)
  const requests=2*sessions+trial.warm,effects=sessions+trial.warm
  for(const [i,pair] of trial.pairs.entries()){
    assert.equal(pair.order,i%2?'BA':'AB')
    for(const k of keys){
      const s=pair[k]
      assert.equal(s.key,k)
      assert.equal(s.instance,'shop-'+k+'-'+(i+1))
      assert.deepEqual(s.pin,k==='A'?trial.pins.previous:trial.pins.candidate)
      responses(s.stats,{[s.instance]:requests},{200:requests},requests)
      assert.equal(s.actions,requests)
      assert.equal(s.submitted,requests)
      assert.equal(s.effects,effects)
      assert.equal(s.openConnections,0)
      for(const snapshot of [s.between,s.after,s.idle])assert.deepEqual(snapshot.pids,s.before.pids)
      assert.ok(s.idle.fds<=s.before.fds+3)
      const metrics={readyMs:round(s.readyMs),shutdownMs:s.shutdownMs,
        idleFds:s.idle.fds,idleRssMiB:s.idle.rssMiB,
        cpuUsPerRequest:round(1000*(s.after.cpuMs-s.before.cpuMs)/(sessions*2))}
      batch(s.warmup,'warm',trial.warm,{200:trial.warm})
      for(const name of ['save','duplicate']){
        const row=s[name]
        batch(row,name,sessions,{200:sessions})
        const {timing:t,profile}=row
        for(const kind of ['scheduled','service','handler','outside','roundTrip']){
          const values=kind==='scheduled'||kind==='service'?t[kind]:profile[kind]
          assert.ok(values.p50<=values.p95&&values.p95<=values.p99&&values.p99<=values.max)
          for(const q of ['p50','p95','p99'])metrics[name+'/'+kind+'/'+q]=values[q]
        }
        metrics[name+'/driver/p99']=t.delay.p99
      }
      assert.ok(Object.values(metrics).every(v=>Number.isFinite(v)&&v>0))
      assert.deepEqual(s.metrics,metrics)
    }
  }
  assert.deepEqual(trial.totals,{submitted:32*requests,actions:32*requests,effects:32*effects,timed:64*sessions})
  const summary=paired(trial.pairs)
  assert.deepEqual(trial.summary,summary)
  const blocked=Object.keys(summary).filter(k=>summary[k].consistent)
  assert.deepEqual(trial.blocked,blocked)
  return {...trial.totals,blocked}
}

export function verifyDatabase(data,{compare,retention,previous,candidate,dbImage,nodeImage,pg}){
  assert.equal(data.dbImage,dbImage)
  assert.equal(data.nodeImage,nodeImage)
  assert.equal(data.pg,pg)
  assert.equal(data.driver,'pg')
  assert.equal(data.platform,'linux')
  assert.deepEqual(data.totals,{200:47,401:1,409:1,422:1,503:1})
  assert.deepEqual([data.migrations,data.interrupted,data.effects,data.openConnections],[2,1,5,0])
  assert.ok(data.reconnected>=2&&data.reconnected<=6)
  const trial=compare?data.comparison:data.load
  assert.equal(trial.mode,'load')
  assert.equal(trial.sessions,sessions)
  assert.equal(trial.rate,config.rate)
  assert.equal(trial.limit,config.limit)
  assert.equal(trial.machine.node,data.node)
  assert.equal(trial.machine.arch,data.arch)
  assert.equal(trial.machine.os,data.platform)
  assert.equal(trial.machine.commit,trial.pins.revision)
  for(const [key,pin] of Object.entries({previous,candidate})){
    assert.equal(trial.pins[key].sdk,pin.framework.integrity)
    assert.equal(trial.pins[key].version,pin.version)
    assert.match(trial.pins[key].build,/^[a-f0-9]{16}$/)
  }
  assert.notEqual(trial.pins.previous.sdk,trial.pins.candidate.sdk)
  return compare?checkPairs(trial):checkUpgrade(trial,retention)
}
