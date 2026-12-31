import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { testBrowser } from '../../release-browser.mjs'
import { digest, json } from '../../support.mjs'
import { now, stamp, shortInterval } from '../clock.mjs'
import { checkTestSpace } from '../space.mjs'
import { meter, round } from '../measure.mjs'
import { prepareStore } from './project.mjs'
import { browserForms, delivery, verifyStore } from './check.mjs'
import { measureReads } from './read.mjs'
import { settings, schedule, summarize, byRoute, matchBuild } from './report.mjs'
import { writes } from './write.mjs'

const {values:{from,output,pilot=false,check,position='page'}}=parseArgs({options:{
  from:{type:'string'},output:{type:'string'},check:{type:'string'},pilot:{type:'boolean'},position:{type:'string'}
}})

function display(report) {
  const summary=summarize(report)
  assert.deepEqual(summary,report.summary)
  const {reads,warm,posts,extraGets,comparison,alerts}=summary
  console.log('Verified',JSON.stringify({pilot:report.pilot,position:report.position,reads,warm,posts,extraGets}))
  for(const {engine,clients,stats} of comparison){
    const fields=Object.fromEntries(['rps','p95','cpuUs','rssMiB'].map(k=>[k,stats[k]]))
    console.log(engine,clients,JSON.stringify(fields))
  }
  console.log('Investigate',JSON.stringify(alerts))
  if(report.pilot)return
  const routes=byRoute(report)
  for(const {engine,clients,kind,stats,alert} of routes)
    console.log('Route p95 ms',engine,clients,kind,JSON.stringify(stats),alert?'Investigate':'')
  if(alerts.length||routes.some(r=>r.alert))process.exitCode=1
}

async function main() {
  if(check){
    assert(!pilot&&!output)
    const saved=json(check)
    assert.equal(saved.pilot,false,'A pilot cannot qualify')
    if(from){
      // Rebuild outside the timing window, using the checked prior tarball
      // and current staged package. Version strings alone are insufficient.
      assert(['layout','page'].includes(saved.position))
      const lab=prepareStore(from,saved.position,settings().engines)
      try{
        for(const [key,build] of Object.entries(lab.builds)){
          const [version,engine]=key.split('-')
          matchBuild(saved.apps[key].build,build.report,version,engine)
        }
        console.log('Matched both SDKs, compiled routes, hosts and fixture sources')
      }finally{lab.cleanup()}
    }
    return display(saved)
  }
  assert.ok(from&&output&&!existsSync(output),'Use --from <pinned tarball> and --output <new path>')
  assert(['layout','page'].includes(position),'Use payload.mjs for the plain HTML storefront')
  const start=stamp()
  const config=settings(pilot)
  const lab=prepareStore(from,position,config.engines)
  const report={position,pilot,config,apps:{},reads:[],started:new Date().toISOString()}
  try{
    const perf=meter(lab.home)
    report.machine=perf.machine
    const driver=await testBrowser()
    try{
      for(const [name,build] of Object.entries(lab.builds)){
        const server=await build.start(lab.path)
        try{
          const check=await verifyStore(server,lab.path)
          const transfer=await delivery(server,driver)
          const forms=await browserForms(server,lab.path,driver)
          report.apps[name]={build:build.report,check,transfer,forms}
          console.log('Verified',name,JSON.stringify(transfer['/catalog/[page]']))
        }finally{await server.stop()}
      }
    }finally{await driver.close()}
    for(const [name,build] of Object.entries(lab.builds)){
      const server=await build.start(lab.path)
      try{report.apps[name].writes=await writes(server,lab.path,config)}
      finally{await server.stop()}
    }
    for(const trial of schedule(config)){
      checkTestSpace(lab.home,'storefront timing')
      const {engine,clients,version,order}=trial
      const {start}=lab.builds[version+'-'+engine]
      console.log('Starting',order,version,engine,clients,new Date().toISOString())
      const server=await start(lab.path)
      const row={case:trial,readyMs:server.readyMs,started:new Date().toISOString()}
      try{
        const first=await server.get('/catalog/1')
        assert.equal(first.status,200)
        assert.equal(first.headers.get('x-bless-engine'),engine)
        assert.match(await first.text(),/Trail Pack 1/)
        await wait(config.idleMs)
        row.idle=perf.sample(server)
        row.sample=await measureReads(server,clients,config,perf)
        await wait(config.idleMs)
        row.settled=perf.sample(server)
        row.settledFds=row.settled.fds
        row.settledMiB=row.settled.rssMiB
      }finally{
        const t=now()
        await server.stop()
        row.shutdownMs=round(now()-t)
      }
      report.reads.push(row)
      console.log('Trial',order,version,engine,clients,JSON.stringify(row.sample.stats))
    }
    report.interval=shortInterval(start,stamp(),{position})
    report.summary=summarize(report)
    writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
    console.log('Store comparison',digest(output))
    display(json(output))
  }catch(error){
    writeFileSync(output+'.incomplete',JSON.stringify(report,null,2)+'\n',{flag:'wx'})
    throw error
  }finally{lab.cleanup()}
}
await main()
