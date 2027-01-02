import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { decide } from './production/beta.mjs'
import { digest } from './support.mjs'

function trial(t,{ordinary=false,publicOnly=false,live=false,stop,wrong}={}){
  const dir=mkdtempSync(join(tmpdir(),'vessel-beta-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const opts={dir,from:'old.tgz'},calls=[]
  const scope=(blocked=[])=>({beta:blocked.length?'blocked':'unverified',blocked,watch:[]})
  const decisions={
    default:scope(ordinary?['shop/p95']:[]),standalone:scope(publicOnly?['public/p99']:[]),
    standaloneLive:scope(live?['live/p99']:[])
  }
  function run(script,args){
    const arg=name=>args[args.indexOf(name)+1]
    assert.ok(args.includes('--from'))
    assert.equal(arg('--from'),opts.from)
    const check=args.includes('--check')
    const action=check?'review':args.includes('--mixed')?'mixed':'live'
    calls.push([action,args.includes('--resume-soaks')])
    if(action===stop)return 1
    const status=Number(!!(action==='live'?live:action==='mixed'?ordinary||publicOnly:ordinary||publicOnly||live))
    if(action==='mixed'){
      assert.ok(script.endsWith('qualify.mjs'))
      mkdirSync(arg('--dir'),{recursive:true})
      writeFileSync(join(arg('--dir'),'summary.json'),'{}')
    }else if(action==='live'){
      assert.ok(script.endsWith('live.mjs'))
      writeFileSync(arg('--output'),'{"source":"live"}')
    }else{
      const measured={live:digest(arg('--check')),full:digest(join(arg('--qualification'),'summary.json'))}
      if(wrong==='digest')measured.live='wrong'
      writeFileSync(arg('--verdict'),JSON.stringify({measured,decisions}))
    }
    return wrong===action?1-status:status
  }
  return {calls,dir,invoke:extra=>decide({...opts,...extra},run),file:join(dir,'verdict.json')}
}

test('the single beta command keeps each failed comparison and rechecks without generating traffic',t=>{
  for(let bits=0;bits<8;bits++){
    const {calls,dir,file,invoke}=trial(t,{ordinary:bits&1,publicOnly:bits&2,live:bits&4})
    assert.equal(invoke(),Number(bits!==0))
    const prior=readFileSync(file)
    assert.equal(invoke({check:true}),Number(bits!==0))
    assert.deepEqual(readFileSync(file),prior)
    assert.deepEqual(calls.map(([name])=>name),['live','mixed','review','review'])
    assert.throws(()=>invoke(),/empty directory/)
    assert.throws(()=>invoke({resume:true}),/already exists/)
    writeFileSync(file,'{}')
    assert.throws(()=>invoke({check:true}),/saved verdict/)
    assert.deepEqual(readdirSync(dir).sort(),['live.json','mixed','verdict.json'])
  }
})

test('partial or contradictory output cannot produce a beta verdict',t=>{
  for(const key of ['live','mixed','review'])for(const option of ['stop','wrong']){
    const {dir,invoke}=trial(t,{[option]:key})
    assert.throws(()=>invoke(),assert.AssertionError)
    assert.ok(!readdirSync(dir).some(name=>name==='verdict.json'||name.startsWith('.review-')))
  }
  assert.throws(()=>trial(t,{wrong:'digest'}).invoke(),assert.AssertionError)
  const {dir,calls,invoke}=trial(t)
  assert.throws(()=>invoke({check:true,resume:true}),/--check/)
  assert.throws(()=>invoke({resume:true}),/Missing live/)
  writeFileSync(join(dir,'live.json'),'{}')
  assert.equal(invoke({resume:true}),0)
  assert.deepEqual(calls,[['mixed',true],['review',false]])
})

test('the beta command cannot silently skip its checks through a symlink',t=>{
  const dir=mkdtempSync(join(tmpdir(),'vessel-symlink-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const link=join(dir,'beta.mjs')
  symlinkSync(new URL('./production/beta.mjs',import.meta.url),link)
  const result=spawnSync(process.execPath,[link],{encoding:'utf8'})
  assert.equal(result.signal,null)
  assert.equal(result.status,1)
  assert.match(result.stderr,/Use --from <previous SDK>/)
})
