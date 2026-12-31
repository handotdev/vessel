// Compare the two counter placements and check retained memory separately.
// Keep a failing comparison in the ledger. A missing comparison is an error.
import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {lstatSync,mkdirSync,readdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {digest,json,root} from '../../support.mjs'
import {checkElapsed} from '../clock.mjs'
import {byRoute,matchBuild,settings,summarize} from './report.mjs'
import {reviewMemory} from './retention.mjs'
import {prepareStore} from './project.mjs'

const versions=['A','B']
const engines=settings().engines
const jobs=[
  ...['layout','page'].map(position=>({key:position,script:'run',args:['--position',position]})),
  ...engines.map(engine=>({key:engine,script:'retention',args:['--position','layout','--clients','48','--engine',engine]}))
]

export function checkCohort(reports,commit) {
  assert.deepEqual(Object.keys(reports).sort(),jobs.map(x=>x.key).sort())
  const {layout,page}=reports
  assert.equal(layout.machine.commit,commit)
  assert.notEqual(page.apps['A-blood'].build.source,layout.apps['A-blood'].build.source)
  let end
  for(const {key,script} of jobs){
    const report=reports[key]
    assert.deepEqual(report.machine,layout.machine,'Different environment for '+key)
    const timing=script==='run'
    assert.equal(report.position,timing?key:'layout')
    if(timing){
      assert.equal(report.pilot,false)
      assert(!('engine' in report))
    }else{
      assert.equal(report.engine,key)
      assert.equal(report.clients,48)
    }
    for(const version of versions){
      const prior=layout.apps[version+'-blood'].build
      if(timing)for(const engine of engines){
        const {build}=report.apps[version+'-'+engine]
        assert.equal(build.sdk,prior.sdk)
        assert.equal(build.version,prior.version)
        if(engine==='standalone')assert.equal(build.host,layout.apps[version+'-'+engine].build.host)
      }
      else matchBuild(report.builds[version],layout.apps[version+'-'+key].build,version,key)
    }
    const first=timing?{at:report.interval.begin,wall:Date.parse(report.interval.start)}:report.runs[0].samples[0]
    if(end)checkElapsed(first.at-end.at,first.wall-end.wall,{key})
    end=timing?{at:report.interval.end,wall:Date.parse(report.interval.finish)}:report.runs.at(-1).samples.at(-1)
    assert(end.at>first.at&&end.wall>first.wall)
  }
}

export function findings(report) {
  if(report.engine)return report.summary.alerts.map(name=>[report.engine,'memory/'+name])
  const alerts=report.summary.alerts.map(({engine,clients,name})=>[engine,report.position+'/'+clients+'/'+name])
  for(const {engine,clients,kind,alert} of byRoute(report)){
    if(alert)alerts.push([engine,report.position+'/'+clients+'/'+kind+'/p95'])
  }
  return alerts
}

function budget(reports,inputs) {
  const byEngine=Object.fromEntries(engines.map(e=>[e,{investigate:[],workloads:[]}]))
  const totals={measured:0,warm:0,posts:0,redirects:0}
  const browser={}
  for(const {key,script} of jobs){
    const report=reports[key]
    const summary=script==='run'?summarize(report):
      reviewMemory(report,Object.fromEntries(versions.map(v=>[v,reports.layout.apps[v+'-'+key].build])))
    assert.deepEqual(report.summary,summary)
    for(const [engine,alert] of findings(report))byEngine[engine].investigate.push(alert)
    totals.measured+=summary.reads
    totals.warm+=summary.warm
    if(script==='run'){
      totals.posts+=summary.posts
      totals.redirects+=summary.extraGets
      browser[key]=Object.fromEntries(versions.map(v=>[v,report.apps[v+'-blood'].transfer]))
      for(const {engine,clients,stats} of summary.comparison){
        byEngine[engine].workloads.push({position:key,clients,stats})
      }
    }else byEngine[key].memory=summary.stats
  }
  return {inputs,machine:reports.layout.machine,totals,byEngine,browser}
}

function verified(command,args,env){
  const result=spawnSync(process.execPath,[join(import.meta.dirname,command+'.mjs'),...args],{cwd:root,stdio:'inherit',env})
  if(result.error)throw result.error
  assert.equal(result.signal,null)
  assert([0,1].includes(result.status))
  return result.status
}

function main(){
  const {values:{from,output,check}}=parseArgs({options:{
    from:{type:'string'},output:{type:'string'},check:{type:'string'}
  }})
  assert(from&&!!output!==!!check,'Use --from previous.tgz with --output new-folder or --check existing-folder')
  const prior=resolve(from),folder=resolve(output||check)
  const receipt=join(root,'.work/npm-release/receipt.json')
  const inputs={commit:json(receipt).commit,receipt:digest(receipt),previous:digest(prior)}
  process.env.npm_config_offline='true'
  const env={...process.env,RECEIPT_DIGEST:process.env.RECEIPT_DIGEST??inputs.receipt}
  const verify=()=>{
    assert.equal(execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}),'','Use a clean checkout')
    assert.equal(digest(prior),inputs.previous)
    assert.equal(digest(receipt),inputs.receipt)
    execFileSync(process.execPath,['.github/scripts/release-receipt.mjs','verify'],{env,cwd:root,stdio:'inherit'})
  }
  verify()
  const index=join(folder,'budget.json')
  if(!check)mkdirSync(folder)
  const reports={},traces={}
  for(const {key,script,args} of jobs){
    const file=join(folder,key+'.json')
    const status=check?null:verified(script,['--from',prior,...args,'--output',file],env)
    assert(lstatSync(file).isFile(),key+' did not complete')
    traces[key]=digest(file)
    const report=reports[key]=json(file)
    if(!check)assert.equal(status,Number(findings(report).length>0),'Unexpected measurement exit for '+key)
  }
  // A child exit of 1 can indicate a finding or a crash. Rebuild both
  // positions in this process. Never count a failed verifier as a finding.
  checkCohort(reports,inputs.commit)
  for(const position of ['layout','page']){
    const lab=prepareStore(prior,position,engines)
    try{
      for(const version of versions)for(const engine of engines){
        const key=version+'-'+engine
        matchBuild(reports[position].apps[key].build,lab.builds[key].report,version,engine)
      }
    }finally{lab.cleanup()}
  }
  const summary=budget(reports,{...inputs,traces})
  verify()
  for(const [key,sha] of Object.entries(traces))assert.equal(digest(join(folder,key+'.json')),sha)
  if(!check)writeFileSync(index,JSON.stringify(summary,null,2)+'\n',{flag:'wx'})
  assert(lstatSync(index).isFile())
  assert.deepEqual(json(index),summary)
  assert.deepEqual(readdirSync(folder).sort(),['budget',...Object.keys(traces)].map(k=>k+'.json').sort())
  console.log('Storefront performance',digest(index),summary.totals)
  for(const [engine,{investigate}] of Object.entries(summary.byEngine)){
    console.log(engine,investigate.length?'Investigate '+investigate.join(', '):'Within the storefront budget')
    if(investigate.length)process.exitCode=1
  }
}

if(import.meta.main)main()
