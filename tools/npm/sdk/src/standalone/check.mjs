// Compile the real deployment graph without picking a host, evaluating
// loaders, signing a binary or replacing either installed build.
import {buildApp} from '../build.mjs'
import {standaloneBlockers} from '../routes.mjs'
import {clean} from '../../bin/terminal.mjs'
import {bundle,diagnoseBundle} from './bundle.mjs'
import {embeddedRoutes} from './manifest.mjs'

export async function checkStandalone(root,version){
  const routes=[],issues=[]
  function issue(feature,reason){
    const message=String(reason?.message??reason).replaceAll(root+'/','').split('\n').map(clean).join('\n')
    issues.push({feature,message})
  }
  let checked=false
  try{
    await buildApp(root,undefined,async manifest=>{
      checked=true
      for(const route of manifest.routes){
        const {file,pattern,kind,prerender}=route
        routes.push({file,pattern,kind,prerender:!!prerender})
        for(const blocker of standaloneBlockers(route))issues.push({file,pattern,...blocker})
      }
      if(!issues.length){
        try{embeddedRoutes(manifest)}
        catch(error){issue('routing',error)}
      }
      // A route needing Node must not hide an incompatible import elsewhere.
      try{await bundle(root,manifest)}
      catch(error){issue('link',error)}
    },{checkOnly:true})
  }catch(error){
    issue('build',error)
    if(!checked){
      const reason=await diagnoseBundle(root)
      if(reason)issue('link',reason)
    }
  }
  return {version,state:issues.length?'blocked':'linked',routes,issues}
}
