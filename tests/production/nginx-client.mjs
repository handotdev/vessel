// Run exclusively inside the disposable client container. The two app
// containers share its private SQLite files. Neither app contains Node.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { connect } from 'node:http2'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { owner, storage } from './store.mjs'

const origin='https://vessel.test:8443'
const nav='application/vnd.vessel+json'
const cookie=i=>'trial=t'+i

function seed(){
  const {env,db,markers,gate}=storage('/dev/shm')
  for(const conn of [db,markers,gate])conn.close()
  writeFileSync('env.json',JSON.stringify(env),{flag:'wx'})
  console.log(JSON.stringify(env))
}

async function walk(phase){
  assert.ok(['before','after'].includes(phase))
  const {assets,builds}=JSON.parse(readFileSync('inputs.json'))
  const {TRIAL_DB:file,TRIAL_GATE:barrier,TRIAL_MARKERS:marks}=JSON.parse(readFileSync('env.json'))
  const db=new DatabaseSync(file,{readOnly:true})
  const gate=new DatabaseSync(barrier)
  const markers=new DatabaseSync(marks,{readOnly:true})
  const rows=sql=>db.prepare(sql).all().map(r=>Object.values(r))
  const session=connect(origin,{ca:readFileSync('tls.crt')})
  const control=createInterface({input:process.stdin})
  const next=control[Symbol.asyncIterator]()
  const seen=[]
  let active='A'
  async function swap(name){
    console.log(name)
    assert.equal((await next.next()).value,name)
    active=name
  }
  async function read(path,status,{i,body,html=false,wrong=false,asset=false,hold=false}={}){
    const server=active
    const method=body?'POST':'GET'
    const stream=session.request({':method':method,':path':path,
      ...(hold&&{'x-trial-hold':phase}),
      ...(wrong&&{':authority':'other.test:8443'}),
      accept:html?'text/html':asset?'*/*':nav,
      ...(i!==undefined&&{cookie:cookie(i)}),
      ...(body&&{origin,'content-type':'application/x-www-form-urlencoded','content-length':Buffer.byteLength(body)})})
    stream.setTimeout(8000,()=>stream.destroy(Error('Timed out at '+path)))
    stream.end(body)
    const [headers]=await once(stream,'response')
    const chunks=[]
    for await(const part of stream)chunks.push(part)
    const bytes=Buffer.concat(chunks)
    assert.equal(headers[':status'],status,method+' '+path+' on '+active+' returned '+headers[':status'])
    seen.push([method,status,wrong||asset?'-':server])
    if(asset||wrong||hold){
      // The public form module contains the field name, never its per-visitor value.
      const content=bytes.toString()
      assert.ok(!/trial=t[0-9]|TRIAL_DB|private-member-|expectedOwner=|INSERT INTO/.test(content))
      if(!asset)assert.ok(!content.includes('expectedOwner'))
      assert.equal(headers['x-bless-engine'],undefined)
      assert.equal(headers['set-cookie'],undefined)
      if(asset){
        assert.match(headers['cache-control'],/immutable/)
        assert.equal(createHash('sha256').update(bytes).digest('hex'),assets[path])
      }
      return
    }
    assert.equal(headers['x-bless-engine'],'standalone')
    assert.notEqual(headers['x-bless-cache'],'prerender')
    assert.match(headers['cache-control'],/no-store/)
    const text=bytes.toString()
    assert.ok(!/trial=t[0-9]|TRIAL_DB|INSERT INTO/.test(text))
    for(const m of text.matchAll(/private-member-\d+/g))assert.equal(m[0],owner(i))
    if(status===303){
      assert.equal(new URL(headers.location,origin).href,origin+path)
      return
    }
    if(html){
      assert.match(headers['content-type'],/text\/html/)
      return text
    }
    const page=JSON.parse(text)
    if(page.build)assert.equal(page.build,builds[server])
    return page
  }
  async function interrupt(){
    // The pause marker is independent of the SQLite transaction being
    // interrupted. Keep the gate locked until the candidate has exited.
    const body=new URLSearchParams({expectedOwner:owner(1),operation:'second',revision:'0'}).toString()
    gate.exec('BEGIN IMMEDIATE')
    try{
      const response=read('/account',502,{body,i:1,hold:true,html:true})
      const reached=markers.prepare("SELECT phase FROM reached WHERE operation='second'")
      const watch=async()=>{
        const end=performance.now()+6000
        while(!reached.get()){
          assert.ok(performance.now()<end,'Missing writer marker')
          await wait(5)
        }
        assert.equal(reached.get().phase,phase)
        assert.deepEqual(rows("SELECT revision FROM journal WHERE operation='second'"),phase==='before'?[]:[[1]])
        await swap('A')
      }
      await Promise.all([response,watch()])
    }finally{gate.exec('ROLLBACK')}
    const saved=phase==='after'
    assert.deepEqual(rows("SELECT owner,revision FROM journal WHERE operation='second'"),saved?[[owner(1),1]]:[])
    await check([1,Number(saved)])
    // Only a verified rollback permits a new submission.
    if(!saved)await read('/account',303,{i:1,body,html:true})
    return saved?['second']:['second','second']
  }
  async function check(revisions){
    assert.deepEqual(await read('/health',200),{instance:active+'-standalone',member:null})
    for(const i of [undefined,0,1]){
      const reader=i===undefined?'public-listener':owner(i)
      assert.ok((await read('/notes',200,{i,html:true})).includes('<h1>'+reader+'</h1>'))
      const notes=await read('/notes',200,{i})
      assert.equal(notes.build,builds[active])
      assert.equal(notes.data.reader,reader)
    }
    for(const i of [0,1]){
      const result=await read('/account',200,{i})
      assert.equal(result.build,builds[active])
      assert.deepEqual(result.data,{owner:owner(i),revision:revisions[i]})
    }
    for(const path of Object.keys(assets))await read(path,200,{asset:true})
    assert.deepEqual(rows('SELECT revision FROM members ORDER BY owner').flat(),revisions)
  }
  try{
    await once(session,'connect')
    assert.equal(session.alpnProtocol,'h2')
    assert.ok(session.socket.authorized)
    assert.notEqual(session.socket.localAddress,session.socket.remoteAddress)
    await read('/health',421,{wrong:true})
    await check([0,0])
    const before=await read('/account',200,{i:0,html:true})
    // Submit the original HTML form after switching upstreams, without JS.
    const fields=new URLSearchParams()
    for(const key of ['expectedOwner','revision','operation']){
      const tag=before.match(new RegExp('<(?:input|button) [^>]*name="'+key+'"[^>]*>'))?.[0]
      const value=tag?.match(/value="([^"]+)"/)?.[1]
      assert.ok(value,key)
      fields.set(key,value)
    }
    assert.deepEqual(Object.fromEntries(fields),{expectedOwner:owner(0),revision:'0',operation:'revision-0'})
    const body=fields.toString()
    await swap('B')
    await check([0,0])
    await read('/account',401,{body})
    await read('/account',409,{body,i:1})
    await read('/account',303,{body,i:0,html:true})
    await check([1,0])
    const second=await interrupt()
    const duplicate=await read('/account',200,{body,i:0})
    assert.deepEqual(duplicate.data,{owner:owner(0),revision:1})
    fields.set('operation','alternate-0')
    const stale=await read('/account',422,{body:fields.toString(),i:0})
    assert.deepEqual(stale.actionData,{error:'Stale revision'})
    await check([1,1])
    assert.deepEqual(rows('SELECT operation FROM executions ORDER BY rowid').flat(),
      ['revision-0','revision-0','revision-0',...second,'revision-0','alternate-0'])
    assert.deepEqual(rows('SELECT owner,operation,expected FROM attempts ORDER BY rowid'),
      [[owner(0),'revision-0',0],...second.map(op=>[owner(1),op,0]),[owner(0),'revision-0',0],[owner(0),'alternate-0',0]])
    assert.deepEqual(rows('SELECT owner,operation,revision FROM journal ORDER BY owner'),
      [[owner(0),'revision-0',1],[owner(1),'second',1]])
    assert.deepEqual(markers.prepare('SELECT operation,phase FROM reached').all().map(r=>[r.operation,r.phase]),[['second',phase]])
    assert.deepEqual(rows('PRAGMA integrity_check'),[['ok']])
    assert.deepEqual(rows('PRAGMA foreign_key_check'),[])
    const count=table=>rows('SELECT count(*) FROM '+table)[0][0]
    console.log(JSON.stringify({requests:seen,executions:count('executions'),attempts:count('attempts'),changes:count('journal')}))
  }finally{
    for(const conn of [db,gate,markers])conn.close()
    session.destroy()
    control.close()
    process.stdin.pause()
  }
}

if(process.argv[2]==='seed')seed()
else{
  assert.equal(process.argv[2],'walk')
  await walk(process.argv[3])
}
