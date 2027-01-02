import { writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { prepare } from './production/lab.mjs'
import { certificate } from './production/proxy.mjs'
import { faults } from './production/faults.mjs'
import { browsers } from './production/browser.mjs'
import { operator } from './production/operator.mjs'
import { firstSaves } from './production/first-save.mjs'
import { verifyFirst, verifyHeld, verifyResilience } from './production/resilience.mjs'
import { heldVisits } from './production/held-visits.mjs'
import { shelves } from './production/shelves.mjs'
import { contention } from './production/contention.mjs'
import { pressure } from './production/pressure.mjs'
import { races } from './production/races.mjs'

const {values}=parseArgs({options:{from:{type:'string'},output:{type:'string'},browser:{type:'boolean'}}})
const lab=prepare(values)
try {
  const tls=certificate(lab.home)
  lab.report.faults=[]
  lab.report.operator=[]
  lab.report.held=[]
  for(const engine of ['blood','standalone']){
    const held=await heldVisits(lab,tls,engine)
    lab.report.held.push(held)
    console.log('Verified',engine,'queued visits to one shopper',held.finished,held.timing.sessionWait)
    const result=await faults(lab,tls,engine)
    lab.report.faults.push(result)
    console.log('Verified',engine,'transactions, drain, cancellation and recovery',JSON.stringify(result))
    const restored=await operator(lab,tls,engine)
    lab.report.operator.push(restored)
    console.log('Verified',engine,'drain, backup, restore, rollback and resumed writes',JSON.stringify(restored))
  }
  lab.report.races=await races(lab,tls)
  lab.report.shelves=await shelves(lab,tls)
  lab.report.pressure=await pressure(lab,tls)
  if(values.browser){
    lab.report.contention=await contention(lab,tls)
    lab.report.browser=await browsers(lab,tls)
  }else lab.report.first=await firstSaves(lab,tls)
  verifyResilience(lab.report)
  verifyHeld(lab.report.held)
  const checked=verifyFirst(lab.report.browser?.first??lab.report.first,lab.report.shelves,values.browser)
  console.log('Verified first saves',JSON.stringify(checked))
  if(values.output)writeFileSync(values.output,JSON.stringify(lab.report,null,2)+'\n',{flag:'wx'})
} finally { lab.cleanup() }
