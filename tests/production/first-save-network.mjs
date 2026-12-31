// Exercise first-save reconciliation while the route index and site icon are
// still loading. The browser must finish those reads before the test replaces
// the document. The ordinary browser suite still uses the normal HTTP cache.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { testBrowser } from '../release-browser.mjs'
import { firstSaves } from './first-save.mjs'
import { prepare } from './lab.mjs'
import { certificate } from './proxy.mjs'
import { verifyFirst } from './resilience.mjs'
import { shelves } from './shelves.mjs'

const {values:{from}}=parseArgs({options:{from:{type:'string'}}})
assert.ok(from,'Pass --from <previous SDK archive>')
const lab=prepare({from})
try{
  const tls=certificate(lab.home)
  const browser=await testBrowser()
  try{
    const delayed=new Set(),finished=new Set(),failed=[]
    const instrumented={
      async newContext(options){
        const context=await browser.newContext(options)
        if(!options.javaScriptEnabled)return context
        context.on('requestfinished',r=>{if(delayed.has(r))finished.add(r)})
        context.on('requestfailed',r=>{if(delayed.has(r))failed.push(new URL(r.url()).pathname)})
        await context.route(/\/(?:_bless\/routes-[\w-]+\.json|runout\.svg)$/,async route=>{
          const request=route.request()
          assert.equal(request.method(),'GET')
          delayed.add(request)
          await wait(180)
          await route.continue()
        })
        return context
      }
    }
    const results=await firstSaves(lab,tls,instrumented)
    const summary=verifyFirst(results,await shelves(lab,tls),true)
    assert.deepEqual(failed,[])
    assert(delayed.size>0,'The browser never requested a delayed resource')
    assert.equal(finished.size,delayed.size)
    for(const request of delayed)assert(finished.has(request))
    console.log('All delayed reads completed',finished.size,summary)
  }finally{await browser.close()}
}finally{lab.cleanup()}
