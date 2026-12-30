// One private rehearsal. Never infer success from a missing result or
// discard the default or snapshot comparison to pass a narrower scope.
import assert from 'node:assert/strict'
import { checkTestSpace } from './space.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { digest, json, root } from '../support.mjs'

const live='tests/production/live.mjs'
const full='tests/production/qualify.mjs'

export function decide({dir,from,check=false,resume=false},run) {
  assert.ok(dir&&from&&!(check&&resume),'Use --from <previous SDK> --dir <private folder> [--check | --resume-soaks]')
  const old=['--from',from],sample=join(dir,'live.json'),qualification=join(dir,'mixed')
  const summary=join(qualification,'summary.json'),verdict=join(dir,'verdict.json')
  if(!check)checkTestSpace(root,'rehearsal setup')
  if(!check&&!resume){
    mkdirSync(dir,{recursive:true})
    assert.equal(readdirSync(dir).length,0,'Choose an empty directory for a new candidate')
  }
  if(!check)checkTestSpace(dir,'rehearsal output')
  if(!check)assert.ok(!existsSync(verdict),'A verdict already exists')
  const exits=[]
  // Confirmed regressions also exit 1. Require evidence for every such
  // exit and compare it with the independently recomputed decision.
  if(!check){
    if(resume)assert.ok(existsSync(sample),'Missing live comparison')
    else{
      exits.push(run(live,[...old,'--output',sample]))
      assert.ok(existsSync(sample),'The live comparison did not complete')
    }
    exits.push(run(full,[...old,'--mixed','--dir',qualification,...(resume?['--resume-soaks']:[])]))
    assert.ok(existsSync(summary),'The mixed rehearsal did not complete')
  }
  const temp=mkdtempSync(join(dir,'.review-'))
  try{
    const path=join(temp,'verdict.json')
    const status=run(live,[...old,'--check',sample,'--qualification',qualification,'--verdict',path])
    assert.ok(existsSync(path),'A comparison or the package verification failed')
    const report=json(path)
    assert.equal(report.measured.live,digest(sample))
    assert.equal(report.measured.full,digest(summary))
    const {decisions}=report
    const blocked=scope=>{
      assert.ok(Array.isArray(scope.blocked))
      assert.equal(scope.beta,scope.blocked.length?'blocked':'unverified')
      return scope.blocked.length>0
    }
    const ordinary=blocked(decisions.default),snapshots=blocked(decisions.standalone)
    const onDemand=blocked(decisions.standaloneLive)
    const outcome=Number(ordinary||snapshots||onDemand)
    assert.equal(status,outcome,'Unexpected review exit')
    if(check)assert.deepEqual(report,json(verdict),'The saved verdict differs from the verified evidence')
    else{
      assert.equal(exits.at(-1),Number(ordinary||snapshots),'Unexpected rehearsal exit')
      if(!resume)assert.equal(exits[0],Number(decisions.standaloneLive.blocked.some(key=>key.startsWith('live/'))),
        'Unexpected live test exit')
      copyFileSync(path,verdict,constants.COPYFILE_EXCL)
    }
    return outcome
  }finally{rmSync(temp,{recursive:true,force:true})}
}

if(import.meta.main){
  const {values:{dir,from,check,'resume-soaks':resume}}=parseArgs({options:{
    dir:{type:'string'},from:{type:'string'},check:{type:'boolean'},'resume-soaks':{type:'boolean'}
  }})
  assert.ok(dir&&from&&!(check&&resume),'Use --from <previous SDK> --dir <private folder> [--check | --resume-soaks]')
  const env={...process.env,npm_config_offline:'true',
    RECEIPT_DIGEST:process.env.RECEIPT_DIGEST??digest(join(root,'.work/npm-release/receipt.json'))}
  const verify=()=>{
    assert.equal(execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}),'','Use a clean checkout')
    execFileSync(process.execPath,['.github/scripts/release-receipt.mjs','verify'],{cwd:root,stdio:'inherit',env})
  }
  verify()
  process.exitCode=decide({dir:resolve(dir),from:resolve(from),check,resume},(script,args)=>{
    const child=spawnSync(process.execPath,[script,...args],{cwd:root,stdio:'inherit',env})
    if(child.error)throw child.error
    assert.equal(child.signal,null,script)
    assert.ok(child.status===0||child.status===1,script+' stopped unexpectedly')
    return child.status
  })
  verify()
  console.log('Checked',join(dir,'verdict.json'),'and',join(dir,'mixed/report.md'))
}
