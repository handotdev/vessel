// The child handles a performance finding by returning status 1. A failed
// assertion can produce the same status. Acknowledge only a normal exit
// over a private pipe, deliberately separate from human-readable output.
import { writeSync } from 'node:fs'
import { isMainThread } from 'node:worker_threads'

if(isMainThread){
  let failed=false
  process.on('uncaughtExceptionMonitor',()=>{failed=true})
  process.once('exit',code=>{
    if(!failed)writeSync(3,String(code))
  })
}
