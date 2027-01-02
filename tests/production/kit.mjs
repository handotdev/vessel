// Prepare a private, relocatable rehearsal. No credentials, compiler,
// database contents, dependency cache or repository checkout go into it.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { digest, root } from '../support.mjs'
import { prepare } from './lab.mjs'

const {values:{target='linux-x64',from,output,compare}}=parseArgs({options:{
  from:{type:'string'},target:{type:'string'},output:{type:'string'},compare:{type:'string'}
}})
assert.ok(['linux-arm64','linux-x64'].includes(target))
assert.ok([undefined,'shop','public','live'].includes(compare))
assert.ok(from&&output&&output.endsWith('.tar.gz'),'Pass --from and a new --output path ending in .tar.gz')
assert.ok(!existsSync(output)&&!existsSync(output+'.sha256'))
const work=mkdtempSync(join(root,'.work/kit-'))
const base=join(work,'vessel')
const version=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()
const record={target,version,compare,builds:{},members:{}}
function collect(folder=''){
  for(const entry of readdirSync(join(base,folder),{withFileTypes:true})){
    const name=join(folder,entry.name)
    if(entry.isDirectory()){collect(name);continue}
    assert.ok(entry.isFile()&&!/\.sqlite|\.env$|\.npmrc$|\.log$/.test(name),name)
    const file=join(base,name)
    assert.ok(!readFileSync(file).includes(Buffer.from(root)),name+' contains the checkout path')
    record.members[name]=digest(file)
  }
}

function stage(key,lab,name){
  const build=lab.builds[name],info=lab.report.builds[name]
  const dest=join(base,key)
  mkdirSync(join(dest,'isolated'),{recursive:true})
  copyFileSync(build.exe,join(dest,'isolated/shop'))
  assert.equal(digest(join(dest,'isolated/shop')),info.executable)
  const regular=join(dest,'regular')
  for(const path of ['package.json','node_modules','.vessel/build'])
    cpSync(join(build.app,path),join(regular,path),{recursive:true})
  record.builds[key]={...info,name,title:build.title,
    listener:digest(join(regular,'node_modules/vessel-react/bin/vessel-'+target))}
}

try{
  mkdirSync(base)
  const live=compare==='live'
  const upgrade=prepare({from,artifactTarget:target,variant:!compare,publicPage:live||compare==='public',noPrerender:live})
  if(live)record.live=upgrade.report.live
  try{
    stage('previous',upgrade,'A')
    stage('new',upgrade,'B')
  }finally{upgrade.cleanup()}
  if(!compare){
    const candidate=prepare({names:['A'],artifactTarget:target})
    try{stage('stable',candidate,'A')}finally{candidate.cleanup()}
  }
  for(const file of [
    'tests/production/baseline.mjs',
    'tests/production/portable.mjs','tests/production/space.mjs','tests/production/store.mjs','tests/production/proxy.mjs','tests/production/lab.mjs',
    'tests/production/contention.mjs','tests/production/pressure.mjs','tests/production/first-save.mjs','tests/production/shelves.mjs',
    'tests/production/views.mjs','examples/shop/lib/seed.server.ts',
    'tests/production/operator.mjs','tests/production/faults.mjs','tests/production/races.mjs','tests/production/measure.mjs',
    'tests/production/workload.mjs','tests/production/arrivals.mjs','tests/production/clock.mjs','tests/production/soak.mjs',
    'tests/production/audit.mjs','tests/production/compare.mjs','tests/production/public.mjs','tests/production/profile.mjs',
    'tests/test-sdk.mjs','tests/support.mjs','standalone/tests/service.mjs','examples/shop-actions/create.mjs',
    'bench/fixture.mjs','bench/http.mjs','bench/system.mjs','bench/shared/poster.svg'
  ]){
    mkdirSync(dirname(join(base,file)),{recursive:true})
    copyFileSync(join(root,file),join(base,file))
  }
  copyFileSync(join(import.meta.dirname,'PORTABLE.md'),join(base,'README.md'))
  collect()
  writeFileSync(join(base,'manifest.json'),JSON.stringify(record,null,2)+'\n',{flag:'wx'})
  const dest=resolve(output)
  execFileSync('tar',['--format=ustar','-czf',dest,'vessel'],{
    cwd:work,env:{PATH:process.env.PATH,COPYFILE_DISABLE:'1'}
  })
  writeFileSync(dest+'.sha256',digest(dest)+'  '+dest.split('/').at(-1)+'\n',{flag:'wx'})
  console.log('Prepared',target,output,digest(dest),'from',version)
}finally{rmSync(work,{recursive:true,force:true})}
