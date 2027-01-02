// Start from the exact timed shop, with dependencies and both runtime
// archives already cached. Remove only this fixture's own build outputs.
// A fresh CLI process runs for every sample. Verification is untimed.
import assert from 'node:assert/strict'
import { existsSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { command, digest, json } from '../support.mjs'
import { paired } from './compare.mjs'
import { prepare } from './lab.mjs'
import { meter } from './measure.mjs'
import { shortInterval, stamp } from './clock.mjs'

const {values:{from,output}}=parseArgs({options:{from:{type:'string'},output:{type:'string'}}})
assert.ok(from&&output&&!existsSync(output),'Pass --from and a new --output file')
const lab=prepare({from,variant:false,retainBuildInputs:true})
try{
  const {machine}=meter(lab.home)
  const pairs=[]
  for(let i=0;i<16;i++){
    const order=i%2?'BA':'AB'
    // Cover both CLI orders equally within each order of releases.
    const commands=i%4<2?['regular','standalone']:['standalone','regular']
    const pair={order,commands}
    for(const name of order){
      const {app,bin,env}=lab.builds[name]
      const pin=lab.report.builds[name]
      const record={metrics:{}}
      for(const mode of commands){
        const standalone=mode==='standalone'
        const args=standalone?['build','--standalone','--offline']:['build']
        for(const folder of ['.vessel','dist'])rmSync(join(app,folder),{recursive:true,force:true})
        const start=stamp()
        command(app,args,env,bin)
        const {elapsedMs,wallMs,...timing}=shortInterval(start,stamp(),{pair:i+1,name,mode})
        record.metrics[mode+'Ms']=elapsedMs
        const id=json(join(app,'.vessel/build/manifest.json')).id
        assert.equal(id,standalone?pin.embeddedId:pin.id)
        record[mode]={id,...timing,wall:wallMs}
        if(standalone){
          const file=join(app,'dist/shop')
          const sha=digest(file)
          assert.equal(sha,pin.executable)
          // The previous SDK predates the verify command. Check the current
          // candidate independently after timing every fresh assembly.
          if(pin.verified)assert.deepEqual(JSON.parse(command(app,['verify',file,'--json'],env,bin)),pin.verified)
          record.standalone.executable=sha
          record.standalone.bytes=statSync(file).size
        }
      }
      pair[name]=record
    }
    pairs.push(pair)
    console.log('Verified build pair',i+1,order,pair.A.metrics,pair.B.metrics)
  }
  const summary=paired(pairs)
  writeFileSync(output,JSON.stringify({...lab.report,machine,pairs,summary,finished:new Date().toISOString()},null,2)+'\n',{flag:'wx'})
  console.log('Verified',output,JSON.stringify(summary))
}finally{lab.cleanup()}
