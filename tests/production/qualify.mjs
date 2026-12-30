// Run one lane at a time. The long path is deliberately opt-in and never
// contacts a package registry or a hosted service.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpus, release } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { digest, json, root } from '../support.mjs'
import { checked, websiteSDK } from '../test-sdk.mjs'
import { runLanes } from './restart.mjs'
import { recoveryRounds } from './overload-audit.mjs'

const {values}=parseArgs({options:{from:{type:'string'},dir:{type:'string'},mixed:{type:'boolean'},'resume-soaks':{type:'boolean'}}})
assert.ok(values.from&&values.dir,'Pass --from <previous SDK archive> --dir <new result directory>')
const dir=resolve(values.dir),from=resolve(values.from)
const target=process.platform+'-'+process.arch
function identity(){
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  const stage=join(root,'.work/npm-release'),candidate=json(join(stage,'manifest.json'))
  const old=websiteSDK(from,{runtimeTarget:target})
  const runtime=old.manifest.runtimes[target]
  checked(old.runtimeDir,runtime)
  const files=[candidate.framework,candidate.generator,candidate.runtimes[target]]
  for(const file of files)checked(stage,file)
  return {target,node:process.version,os:release(),cpu:cpus()[0].model,cores:cpus().length,
    commit:git('rev-parse','HEAD'),clean:git('status','--porcelain')==='',
    prior:[old.manifest.framework.integrity,runtime.integrity],current:files.map(f=>f.integrity),
    manifest:digest(join(stage,'manifest.json')),mixed:Boolean(values.mixed)}
}

const plan=new Map()
function run(script,flags,browser){
  const pos=flags.indexOf('--output')
  assert.ok(pos>=0)
  const name=basename(flags[pos+1])
  assert.ok(!plan.has(name))
  plan.set(name,()=>execute(script,flags,browser))
}

function execute(script,flags,browser){
  const env={...process.env,npm_config_offline:'true'}
  if(browser){
    env.VESSEL_TEST_BROWSER=browser
    const cache=env['VESSEL_'+browser.toUpperCase()+'_CACHE']
    if(cache)env.PLAYWRIGHT_BROWSERS_PATH=cache
  }
  const soak=script==='tests/production/load.mjs'&&!flags.includes('--mode')
  // Keep the error output on a failed hour so that only a recorded jump
  // in the independent clock can be distinguished from a failing server.
  execFileSync(process.execPath,[script,...flags],{cwd:root,stdio:soak?['ignore','inherit','pipe']:'inherit',env})
}
const previous=['--from',from]
const file=name=>['--output',join(dir,'final-'+name+'.json')]
for(const browser of ['chrome','firefox','webkit'])
  run('tests/production.mjs',[...previous,'--browser',...file(browser)],browser)
run('tests/production/wire.mjs',[...previous,...file('wire')],'chrome')
run('tests/standalone-routing.mjs',['--browser',...file('routing')],'chrome')
run('tests/standalone-compat.mjs',file('compat'))
run('tests/production/recovery.mjs',[...previous,'--rounds',String(recoveryRounds),...file('overload')])
run('tests/production/builds.mjs',[...previous,...file('builds')])
for(const mix of ['shop','public']){
  for(const engine of ['blood','standalone']){
    run('tests/production/load.mjs',[...previous,'--mode','compare','--engine',engine,'--mix',mix,
      '--rounds','16','--seconds','16','--warm','4','--rate','800','--users','640','--idle','11',...file(engine+'-'+mix)])
  }
}
for(const engine of ['blood','standalone'])
  run('tests/production/load.mjs',['--engine',engine,...file('soak-'+engine)])
if(values.mixed){
  for(const [engine,peer] of [['blood','standalone'],['standalone','blood']]){
    run('tests/production/load.mjs',[...previous,'--engine',engine,'--peer',peer,...file('upgrade-'+engine+'-'+peer)])
  }
}
runLanes(dir,[...plan.keys()],{resume:values['resume-soaks'],identity,execute:file=>plan.get(file)()})
execute('tests/production/gate.mjs',[...previous,'--dir',dir,'--output',join(dir,'summary.json'),
  '--report',join(dir,'report.md'),...(values.mixed?['--mixed']:[])])
