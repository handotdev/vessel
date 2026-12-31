// One local comparison. No network access or package installation on the host.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {review} from './review.mjs'

const [release,digest,launch,control,...optional]=process.argv.slice(2)
assert(release&&digest&&launch&&control&&optional.length<=2,
  'Use compare.mjs release-dir receipt-sha256 launch-input public.tgz [framework-lab] [cache]')
const work=resolve(import.meta.dirname,'../../.work')
mkdirSync(work,{recursive:true})
const out=mkdtempSync(join(work,'peers-')),input=join(out,'input')
console.log('Output',out)
execFileSync(process.execPath,[join(import.meta.dirname,'stage.mjs'),'--candidate',
  release,digest,input,launch,control,...optional],{stdio:'inherit'})
const pin=createHash('sha256').update(readFileSync(join(input,'peers.json'))).digest('hex')
for(const mode of ['pilot','study']){
  const dir=join(out,mode)
  execFileSync('sh',[join(import.meta.dirname,'run.sh'),input,dir,mode],{stdio:'inherit'})
  const result=await review(input,dir,pin,mode==='pilot')
  writeFileSync(join(dir,'review.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'})
  console.log(mode,result.measured,'measured requests,',result.warm,'warmups')
  if(mode==='study'){
    console.log('Full comparison',join(dir,'linux.json'))
    console.log('Review',join(dir,'review.json'))
    console.log('Investigate',result.regressions,'Watch',result.watch)
    if(result.regressions.length)process.exitCode=1
  }
}
