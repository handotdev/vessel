// A pause is never a successful result. Only an interruption of the
// independent arrival clock can produce a single-use restart record. A
// slow worker, failed assertion, partial output or failed gate cannot.
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { digest, json } from '../support.mjs'

const hour=/^final-(?:soak|upgrade)-[a-z-]+\.json$/
const checkpoint=i=>'interrupted-'+i+'.json'
const proof=(directory,file)=>{
  const path=join(directory,file)
  assert.ok(lstatSync(path).isFile(),'Expected a regular receipt')
  return {file,sha256:digest(path)}
}
function gap(error){
  if(error?.status!==1)return
  const stderr=String(error.stderr)
  const matches=[...stderr.matchAll(/^Stopped arrivals (\{.*\})$/gm)]
  if(matches.length!==1||!/^Error: Arrival clock skipped over two seconds$/m.test(stderr))return
  try{return interrupted(JSON.parse(matches[0][1]))}catch{return}
}

function interrupted(row){
  if(!row||typeof row!=='object')return
  const {previousDue,due,issued,completed,unverified,total,rate,statuses}=row
  if(![previousDue,due,issued,completed].every(n=>Number.isSafeInteger(n)&&n>=0))return
  if(rate!==320||![10000,1600,1152000].includes(total)||due>total||due-previousDue<=2*rate)return
  // A clock gap can occur while a second visit is still waiting on the
  // first. A late but verified response still disqualifies that restart.
  if(row.overdueVisits!==0)return
  if(total!==10000&&row.reconciliation!=='verified')return
  if(issued!==previousDue||completed!==issued||unverified!==0||!statuses||typeof statuses!=='object'||Array.isArray(statuses))return
  if(Object.entries(statuses).some(([key,n])=>!['200','303','422'].includes(key)||!Number.isSafeInteger(n)||n<1))return
  if(Object.values(statuses).reduce((s,n)=>s+n,0)!==completed)return
  return row
}

export function runLanes(dir,plan,{resume=false,identity,execute}){
  mkdirSync(dir,{recursive:true})
  const names=readdirSync(dir)
  if(!resume)assert.equal(names.length,0,'Choose an empty result directory to avoid mixing candidates')
  const source=identity()
  let number=0
  const done=[]
  if(resume){
    const records=names.filter(n=>/^interrupted-\d+\.json$/.test(n))
    number=records.length
    assert.ok(number,'No clock interruption in this directory')
    assert.ok(source.clean,'Resuming requires the original clean checkout')
    const expected=[]
    for(let i=1;i<=number;i++){
      const name=checkpoint(i)
      const record=json(join(dir,name))
      assert.ok(interrupted(record.interruption),'Invalid interruption evidence')
      expected.push(name)
      if(i<number){
        expected.push(name+'.used')
        assert.equal(json(join(dir,name+'.used')).checkpoint,digest(join(dir,name)))
      }
      assert.deepEqual(record.plan,plan,'Qualification plan changed')
      assert.deepEqual(record.source,source,'Qualification inputs changed')
      assert.ok(record.done.length>=done.length)
      assert.deepEqual(record.done.slice(0,done.length),done)
      assert.ok(hour.test(plan[record.done.length]))
      while(done.length<record.done.length){
        const file=plan[done.length]
        const receipt=proof(dir,file)
        assert.deepEqual(receipt,record.done[done.length],'Completed result digest changed')
        done.push(receipt)
        expected.push(file)
      }
    }
    const last=join(dir,checkpoint(number))
    assert.ok(!existsSync(last+'.used'),'This restart was already used')
    assert.deepEqual(names.sort(),expected.sort(),'Unexpected file or partial result. Start a fresh run.')
    writeFileSync(last+'.used',JSON.stringify({checkpoint:digest(last),at:new Date().toISOString()})+'\n',{flag:'wx'})
    console.log('Rechecked',done.length,'completed files. Starting',plan[done.length],'from zero.')
  }
  for(const file of plan.slice(done.length)){
    try{execute(file)}
    catch(error){
      const interruption=hour.test(file)&&gap(error)
      if(interruption&&source.clean&&!existsSync(join(dir,file))){
        assert.deepEqual(identity(),source,'Qualification inputs changed during the run')
        const record={source,plan,done,interruption,at:new Date().toISOString()}
        writeFileSync(join(dir,checkpoint(number+1)),JSON.stringify(record,null,2)+'\n',{flag:'wx'})
        console.error('Keep the failure log. After confirming a host interruption use --resume-soaks to restart this entire lane.')
      }
      throw error
    }
    done.push(proof(dir,file))
  }
  assert.deepEqual(identity(),source,'Qualification inputs changed during the run')
  for(const receipt of done)assert.deepEqual(proof(dir,receipt.file),receipt,'Changed receipt before verification')
}
