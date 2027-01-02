// Both programs are part of the test. Rebuild from the measured checkout
// with its pinned SDKs and offline pg tree. No database process is needed.
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { json, text } from '../../support.mjs'

export async function verifyPostgresApps(dir,from,comparison,retention){
  const library=file=>import(pathToFileURL(join(dir,'tests',file+'.mjs')))
  const {testSDK,websiteSDK}=await library('test-sdk')
  const {build}=await library('support')
  const base=join(dir,'tests/production/postgres')
  const prior=websiteSDK(from,{runtimeTarget:process.platform+'-'+process.arch})
  const current=json(join(dir,'.work/npm-release/manifest.json'))
  const {dependencies}=json(join(base,'package.json'))
  const source=text(join(base,'pool.server.ts'))
  for(const [timed,trial] of [[true,comparison],[false,retention]]){
    const home=mkdtempSync(join(dir,'.work/postgres-review-'))
    try{
      const env={PATH:process.env.PATH,HOME:home,CI:'true',npm_config_offline:'true',VESSEL_RUNTIME_CACHE:join(home,'cache')}
      for(const key of ['candidate','previous']){
        const earlier=key==='previous'
        const app=earlier?join(home,'older/trial'):join(home,'trial')
        const bin=testSDK(app,earlier?prior:undefined)
        const folder=join(app,'app/picks')
        mkdirSync(folder,{recursive:true})
        cpSync(join(base,'page.tsx'),join(folder,'page.tsx'))
        cpSync(join(dir,'tests/fixture/tsconfig.json'),join(app,'tsconfig.json'))
        writeFileSync(join(folder,'pool.server.ts'),timed?source:source+'\n'+text(join(base,'sample.ts')))
        writeFileSync(join(app,'package.json'),JSON.stringify({...json(join(app,'package.json')),dependencies}))
        cpSync(join(base,'node_modules'),join(app,'node_modules'),{recursive:true})
        if(!earlier)writeFileSync(join(app,'vessel.config.json'),JSON.stringify({runtime:'auto'}))
        build(app,env,bin)
        const sdk=earlier?prior.manifest:current
        const id=json(join(app,'.vessel/build/manifest.json')).id
        assert.deepEqual(trial.pins[key],{version:sdk.version,sdk:sdk.framework.integrity,build:id},
          'PostgreSQL '+(timed?'comparison':'retention')+' differs from the '+key+' app')
        console.log('Rebuilt PostgreSQL',timed?'comparison':'retention',key,id)
      }
    }finally{rmSync(home,{force:true,recursive:true})}
  }
}
