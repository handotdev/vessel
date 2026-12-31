// Check delivery without asking a developer machine for a stable timing sample.
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import { testBrowser } from '../../release-browser.mjs'
import { prepareStore } from './project.mjs'
import { browserForms, delivery, verifyStore } from './check.mjs'

const positions=['layout','page','plain']
const routes=['/account','/cart','/catalog/[page]','/search']

export function checkPayload(position,apps){
  assert(positions.includes(position))
  const plain=position==='plain'
  for(const engine of ['blood','standalone']){
    const prior=apps['A-'+engine],current=apps['B-'+engine]
    assert.notEqual(current.build.sdk,prior.build.sdk)
    for(const app of [prior,current]){
      assert.equal(app.build.engine,engine)
      assert.equal(app.build.source,apps['A-blood'].build.source)
      assert.deepEqual(Object.keys(app.transfer).sort(),routes)
      assert.deepEqual(Object.keys(app.build.routes).sort(),routes)
    }
    for(const key of routes){
      const route=current.build.routes[key],before=prior.transfer[key],after=current.transfer[key]
      assert.equal(route.mode,plain?'html':'islands',key)
      assert.deepEqual(route.widgets,plain?[]:['Counter'])
      assert.equal(after.clicked,!plain)
      assert.equal(after.scripts,route.paths.length)
      assert.equal(after.scripts,route.files)
      assert.equal(after.js,route.js)
      assert.equal(after.inline,plain?0:Buffer.byteLength('{"islands":[[]]}'))
      assert(plain?after.js===0&&after.scripts===0:after.js>0&&after.scripts>0)
      assert(after.js<=before.js&&after.inline<=before.inline,'Initial payload increased for '+position+' '+key)
      if(position==='layout')assert.deepEqual(route.paths,current.build.routes['/catalog/[page]'].paths,
        'Expected a reusable counter bundle on '+key)
    }
  }
  for(const v of ['A','B']){
    const standard=apps[v+'-blood'],exe=apps[v+'-standalone']
    assert.equal(standard.build.sdk,exe.build.sdk)
    assert.equal(standard.build.build,exe.build.build)
    assert.deepEqual(standard.build.routes,exe.build.routes)
    assert.deepEqual(standard.transfer,exe.transfer)
  }
}

async function main(){
  const {values:{from}}=parseArgs({options:{from:{type:'string'}}})
  assert(from,'Use --from <previous SDK tarball>')
  const sources=new Set()
  for(const position of positions){
    const lab=prepareStore(from,position,['blood','standalone'])
    try{
      const driver=await testBrowser()
      const apps={}
      try{
        for(const [name,build] of Object.entries(lab.builds)){
          const server=await build.start(lab.path)
          try{
            await verifyStore(server,lab.path)
            const transfer=await delivery(server,driver)
            const forms=await browserForms(server,lab.path,driver)
            assert.equal(forms.length,6)
            apps[name]={build:build.report,transfer}
          }finally{await server.stop()}
        }
      }finally{await driver.close()}
      checkPayload(position,apps)
      sources.add(apps['B-blood'].build.source)
      for(const key of routes){
        const {scripts,js,inline}=apps['B-blood'].transfer[key]
        console.log(position,key,'both engines',JSON.stringify({scripts,js,inline}))
      }
    }finally{lab.cleanup()}
  }
  assert.equal(sources.size,positions.length)
}

if(import.meta.main)await main()
