// Independent arrival clock. A busy proxy or a slow response may delay
// issuance, but cannot move the next scheduled arrival or erase its wait.
import { parentPort, workerData } from 'node:worker_threads'
import { now, stamp } from './clock.mjs'

const timer=new Int32Array(new SharedArrayBuffer(4))
const {rate,total}=workerData
const initial=stamp(),start=initial.at+10
parentPort.postMessage({start,wall:initial.wall+10,span:initial.span})
let due=0
while(due<total){
  const left=start+(due+1)*1000/rate-now()
  if(left>0)Atomics.wait(timer,0,0,left)
  const scheduled=Math.min(total,Math.floor((now()-start)*rate/1000))
  if(scheduled>due)parentPort.postMessage(due=scheduled)
}
