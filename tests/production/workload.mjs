// An independent client model. Only the server can issue a shop cookie.
// Expected operations, identities and revisions come from the schedule,
// never from the page or from a database read during the run.
import assert from 'node:assert/strict'
import { statfsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { reservation, sessionKey } from './shelves.mjs'
import { verifyShopData, verifySnapshot } from './views.mjs'
import { addTimings, now, paced, tailTimings } from './measure.mjs'
import { cookie, nav, owner } from './lab.mjs'

const modes=['shopForm','accountData','saved','nativeForm','health','accountHtml','publicFile','detail',
  'enhancedForm','identity','shopHtml','invalidForm','browserAsset','homeData','accountData','saved']
const slug=i=>i%2?'blue-hour':'after-rain'
const select=(n,users)=>modes[((n%users)*7+Math.floor(n/users))%modes.length]
const tally=(map,key)=>{map[key]=(map[key]??0)+1}
const scalar=(db,statement)=>db.prepare(statement).get().n
const leaked=/runout=|trial=t\d|TRIAL_DB|INSERT INTO (picks|journal)|BLESS_SHOP_SERVER_ONLY|node:sqlite|pending_shelves|first_saves|[0-9a-f]{48}/

export async function workload(lab,front,store,users,rate,limit){
  const {db}=store
  const revisions=new Uint32Array(users)
  const saved=new Uint8Array(users), active=new Map(), identities=new Set()
  const failures=new Map()
  const sessions=new Map(),tokens=new Set()
  const counts={},statuses={}
  const titles=new Map(Object.values(lab.builds).map(item=>[item.name,item.title]))
  const [url,asset]=[...lab.assets].filter(([path])=>path.endsWith('.js')).sort((a,b)=>a[1].bytes.length-b[1].bytes.length)[0]
  const visits=new Uint32Array(users)
  let begun=0,finished=0,submitted=0,saves=0
  // Reserve every identity through the real origin before the scheduled
  // writes. Count and time this phase independently of warmup and load.
  assert.ok(users<=16384,'The shop limits unused reservations to 16,384')
  const opening=await paced({rate:Math.min(320,rate),total:users,limit,tails:tailTimings(),async send(i){
    const reply=await front.send('/',{headers:{accept:nav}})
    if(reply.status!==200){
      const instance=/^[AB]-(blood|standalone)$/.test(reply.instance)?reply.instance:'gateway'
      assert.fail('First visit '+i+' on '+instance+' returned HTTP '+reply.status)
    }
    const [version,engine]=reply.instance.split('-')
    assert.ok(titles.has(version))
    assert.equal(reply.headers['x-bless-engine'],engine)
    assert.match(reply.headers['cache-control'],/no-store/)
    assert.doesNotMatch(reply.body,leaked)
    assert.match(reply.headers['content-type'],/application\/json/)
    const state=JSON.parse(reply.body)
    assert.equal(state.build,lab.builds[version].id)
    verifyShopData('homeData',state.data,[])
    const token=reservation(reply.headers)
    const key=sessionKey(token)
    assert.ok(!tokens.has(key),'Server issued the same identity twice')
    tokens.add(key)
    sessions.set(i,token)
    return {mode:'reserve',status:reply.status,instance:reply.instance,timing:reply.headers['server-timing']}
  }})
  assert.equal(sessions.size,users)
  assert.deepEqual(opening.statuses,{200:users})
  const observer=new DatabaseSync(store.shop)
  try{
    assert.equal(scalar(observer,'SELECT count(*) n FROM pending_shelves'),users)
    for(const table of ['sessions','picks','first_saves'])assert.equal(scalar(observer,'SELECT count(*) n FROM '+table),0)
    for(const {id} of observer.prepare('SELECT id FROM pending_shelves').iterate())assert.ok(tokens.has(id))
    observer.exec(`CREATE TABLE changes(session TEXT,slug TEXT,saved INTEGER) STRICT;
      CREATE TRIGGER saved AFTER INSERT ON picks BEGIN INSERT INTO changes VALUES(new.session,new.slug,1); END;
      CREATE TRIGGER removed AFTER DELETE ON picks BEGIN INSERT INTO changes VALUES(old.session,old.slug,0); END;`)
  } finally {observer.close()}

  async function issue(n,mode){
    const i=n%users
    assert.ok(!active.has(i),'Overlapping work for an identity. Increase the session count.')
    active.set(i,n)
    const token=sessions.get(i)
    const pick=saved[i]?[slug(i)]:[]
    const previous=revisions[i]
    const headers={accept:nav}
    let path='/account', form, expected=200
    if(mode==='browserAsset')path=url
    else if(mode==='publicFile')path='/probe.txt'
    else if(mode==='health')path='/health'
    else if(['shopForm','saved','shopHtml','homeData','detail'].includes(mode)){
      path=mode==='detail'?'/records/'+slug(i):mode==='saved'?'/saved':'/'
      if(mode==='shopHtml')headers.accept='text/html'
      headers.cookie=token
      if(mode==='shopForm'){
        if(lab.traceShelves)headers['x-trial-index']=String(n)
        form={slug:slug(i),intent:saved[i]?'remove':'save'}
        expected=303
        headers.accept='text/html'
      }
    }else{
      identities.add(i)
      headers.cookie=cookie(i)
      if(mode==='accountHtml')headers.accept='text/html'
      if(mode==='identity')path='/health'
      if(mode==='invalidForm'){
        form={operation:'invalid.'+n,revision:String(previous),expectedOwner:owner(i)}
        expected=422
      }else if(mode==='nativeForm'||mode==='enhancedForm'){
        form={operation:'intent-'+n,revision:String(previous),expectedOwner:owner(i)}
        if(mode==='nativeForm'){headers.accept='text/html';expected=303}
      }
    }
    if(form)submitted++
    const reply=await front.send(path,{headers,form})
    const {status,instance,body}=reply
    tally(statuses,status)
    if(status!==expected&&failures.size<32){
      const detail={status,expected}
      if(/^(?:[AB]-(?:blood|standalone)|assets)$/.test(instance))detail.instance=instance
      const retry=reply.headers['retry-after']
      if(/^\d{1,6}$/.test(retry))detail.retry=Number(retry)
      addTimings(detail,reply.headers['server-timing'])
      failures.set(n,detail)
    }
    assert.equal(status,expected,'Unexpected '+status+' on '+mode+' request '+n+' via '+instance)
    if(mode==='browserAsset'){
      assert.equal(instance,'assets')
      assert.ok(reply.bytes.equals(asset.bytes))
      assert.match(reply.headers['cache-control'],/immutable/)
    }else{
      const [build,engine]=instance.split('-')
      assert.ok(titles.has(build))
      assert.equal(reply.headers['x-bless-engine'],engine)
      if(mode==='publicFile')assert.equal(body,'vessel-public\n')
      else{
        assert.doesNotMatch(body,leaked)
        assert.match(reply.headers['cache-control'],/no-store/)
        assert.equal(reply.headers['set-cookie'],undefined)
        if(mode==='shopForm'){
          assert.ok(sessions.has(i))
          assert.equal(reply.headers.location,path)
          saved[i]=1-saved[i]
          saves+=saved[i]
          visits[i]++
        }else if(mode==='nativeForm'){
          assert.equal(reply.headers.location,path)
          revisions[i]++
        }else if(mode==='accountHtml'||mode==='shopHtml'){
          assert.match(reply.headers['content-type'],/text\/html/)
          if(mode==='accountHtml'){
            assert.ok(body.includes(`<output data-owner="${owner(i)}">${previous}</output>`))
            assert.ok(body.includes(`name="expectedOwner" value="${owner(i)}"`))
            for(const found of body.matchAll(/private-member-\d+/g))assert.equal(found[0],owner(i))
            verifySnapshot(body,lab.builds[build].id,{owner:owner(i),revision:previous})
          }else{
            assert.doesNotMatch(body,/private-member-/)
            assert.ok(body.includes('<h1>'+titles.get(build)+'</h1>'))
            const marked=[...body.matchAll(/data-save="([^"]+)"[^>]*aria-pressed="true"/g)].map(m=>m[1])
            assert.deepEqual(marked,pick)
            verifySnapshot(body,lab.builds[build].id,null,pick)
          }
        }else{
          assert.match(reply.headers['content-type'],/application\/json/)
          const result=JSON.parse(body)
          if(mode==='identity'||mode==='health'){
            assert.deepEqual(result,{instance,member:mode==='identity'?{owner:owner(i),revision:previous}:null})
          }else{
            assert.equal(result.build,lab.builds[build].id)
            const {data}=result
            if(['saved','homeData','detail'].includes(mode)){
              assert.doesNotMatch(body,/private-member-/)
              verifyShopData(mode,data,pick,slug(i))
            }else{
              if(mode==='enhancedForm')revisions[i]++
              if(mode==='invalidForm')assert.deepEqual(result.actionData,{error:'Invalid operation'})
              assert.deepEqual(data,{owner:owner(i),revision:revisions[i]})
            }
          }
        }
      }
    }
    active.delete(i)
    finished++
    tally(counts,mode)
    return {status,mode,instance,timing:reply.headers['server-timing']}
  }

  // Only used on a failed batch after every in-flight call settles.
  // The schedule identifies the submitted operation. Never expose the
  // account, cookie, user-supplied form fields, raw header or error body.
  function inspect(){
    const rows=[],readErrors={}
    // Record independent observations. A broken signal store must never
    // discard the HTTP evidence, or a readable ledger and shelf. These
    // codes describe the audit read, not the cause of the original error.
    function read(area,fn){
      try{return fn()}
      catch(error){
        if(!Object.hasOwn(readErrors,area))
          readErrors[area]=error?.code==='ERR_SQLITE_ERROR'&&Number.isSafeInteger(error.errcode)?error.errcode:null
      }
    }
    const executions=read('ledger',()=>scalar(db,'SELECT count(*) n FROM executions'))
    const journal=read('ledger',()=>scalar(db,'SELECT count(*) n FROM journal'))
    const shop=read('shop',()=>new DatabaseSync(store.shop,{readOnly:true}))
    const shopEffects=shop&&read('shop',()=>scalar(shop,'SELECT count(*) n FROM changes'))
    function fault(row,stages){
      read('signals',()=>{
        const [value,duplicate]=store.markers.prepare('SELECT stage, sqlite FROM failures WHERE sequence=? LIMIT 2').all(row.index)
        if(!value)return
        if(duplicate||!stages.includes(value.stage)||!Number.isSafeInteger(value.sqlite))row.ambiguousFailure=true
        else row.failure={stage:value.stage,sqlite:value.sqlite}
      })
    }
    try{
      for(const [i,index] of active){
        if(rows.length===32)break
        const mode=select(index,users)
        const row={index,mode,...failures.get(index)}
        rows.push(row)
        if(['enhancedForm','nativeForm','invalidForm'].includes(mode)){
          const operation=(mode==='invalidForm'?'invalid.':'intent-')+index
          const count=(connection,table)=>connection.prepare(
            'SELECT count(*) n FROM '+table+' WHERE operation=?'
          ).get(operation).n
          row.expectedBefore=revisions[i]
          row.denied=read('signals',()=>count(store.markers,'denied'))
          row.executions=read('ledger',()=>count(db,'executions'))
          row.attempts=read('ledger',()=>count(db,'attempts'))
          row.commits=read('ledger',()=>count(db,'journal'))
          row.current=read('ledger',()=>db.prepare('SELECT revision FROM members WHERE owner=?').get(owner(i))?.revision)
          fault(row,['attempt','admit','write','commit','after'])
        }else if(mode==='shopForm'){
          row.expectedBefore=visits[i]
          if(lab.traceShelves)fault(row,['entry','shelf'])
          if(shop)read('shop',()=>{
            // A final empty shelf can hide an extra save and removal. Check
            // the entire alternating history for the one scheduled record.
            const key=sessionKey(sessions.get(i)),record=slug(i)
            const log=shop.prepare('SELECT slug,saved FROM changes WHERE session=? ORDER BY rowid')
            let n=0,valid=true
            for(const change of log.iterate(key)){
              n++
              if(change.slug!==record||change.saved!==n%2)valid=false
            }
            row.changes=n
            row.saved=shop.prepare('SELECT count(*) n FROM picks WHERE session=? AND slug=?').get(key,record).n
            const total=shop.prepare('SELECT count(*) n FROM picks WHERE session=?').get(key).n
            valid=valid&&row.saved===n%2&&total===row.saved
            row.shelfState=valid&&n===visits[i]?'unchanged':valid&&n===visits[i]+1?'applied':'inconsistent'
          })
        }
      }
    }finally{if(shop)read('shop',()=>shop.close())}
    // This is a reading after in-flight work settles, never proof of the
    // cause. Recording it must not interfere with the independent journal.
    let availableMiB
    try{
      const {bavail,bsize}=statfsSync(store.folder)
      availableMiB=Math.floor(bavail*bsize/(1024*1024))
    }catch{}
    // Admission can expire on either side of the durable attempt. A
    // recorded attempt needs an unambiguous pre-update refusal. Never
    // infer the outcome of a write or commit failure from HTTP status.
    function refused(row){
      if(!['nativeForm','enhancedForm'].includes(row.mode)||row.executions!==1||
        row.denied!==0||row.ambiguousFailure)return false
      if(row.attempts===0)return [500,503].includes(row.status)&&(!row.failure||row.failure.stage==='attempt')
      return row.attempts===1&&row.status===503&&row.failure?.stage==='admit'&&row.failure.sqlite===0
    }
    let effectCheck
    if(rows.length && rows.length===active.size && finished+rows.length===begun &&
      !last.size && !Object.keys(readErrors).length && rows.every(refused)){
      try{
        verifyProxy(begun)
        for(const row of rows){
          assert.equal(row.commits,0)
          assert.equal(row.current,row.expectedBefore)
        }
        const attempted=rows.filter(row=>row.attempts===1)
        verifyEffects(attempted)
        effectCheck={status:'matched',shopEffects,journal,withoutAttempt:rows.length-attempted.length}
        if(attempted.length)effectCheck.afterAttempt=attempted.length
      }catch{effectCheck={status:'failed'}}
    }
    return {availableMiB,executions,journal,shopEffects,...(effectCheck&&{effectCheck}),...(Object.keys(readErrors).length?{readErrors}:{}),
      begun,verified:finished,pending:active.size,undispatched:begun-finished-active.size,
      submitted,forwarded:front.stats.forwardedPosts,statuses,omitted:active.size-rows.length,rows}
  }

  function verifyProxy(issued){
    assert.equal(front.stats.requests,issued+users)
    assert.equal(front.stats.completed,issued+users)
    assert.equal(front.stats.incomplete,0)
    assert.deepEqual(front.stats.statuses,{...statuses,200:(statuses[200]??0)+users})
    assert.equal(front.stats.posts,submitted)
    assert.equal(front.stats.forwardedPosts,submitted)
    assert.equal(front.stats.wrongEngine,0)
    assert.equal(front.stats.failed,0)
    assert.deepEqual(front.stats.routed,front.stats.engines)
    assert.equal(front.stats.assets,counts.browserAsset??0)
    assert.equal(front.stats.assets+front.stats.forwarded,front.stats.requests)
    assert.equal(Object.values(front.stats.engines).reduce((a,b)=>a+b,0),front.stats.forwarded)
  }

  function verifyEffects(refused=[]){
    const effects=(counts.nativeForm??0)+(counts.enhancedForm??0)
    const executions=scalar(db,'SELECT count(*) n FROM executions')
    assert.equal(executions,submitted)
    assert.equal(scalar(db,"SELECT count(*) n FROM executions WHERE operation='save'"),saves)
    assert.equal(scalar(db,"SELECT count(*) n FROM executions WHERE operation='remove'"),(counts.shopForm??0)-saves)
    const entries=new Uint8Array(begun)
    for(const {operation} of db.prepare("SELECT operation FROM executions WHERE operation NOT IN ('save','remove')").iterate()){
      const valid=operation.startsWith('intent-')
      const n=Number(operation.slice(valid?7:8))
      assert.ok(Number.isSafeInteger(n)&&n>=0&&n<begun)
      assert.equal(operation,(valid?'intent-':'invalid.')+n)
      assert.equal(entries[n],0)
      entries[n]=1
      assert.ok((valid?['nativeForm','enhancedForm']:['invalidForm']).includes(select(n,users)))
    }
    // Equal totals alone cannot rule out a missing action entry.
    for(let n=0;n<begun;n++){
      if(['nativeForm','enhancedForm','invalidForm'].includes(select(n,users)))assert.equal(entries[n],1)
    }
    // Every attempt must be either a confirmed change or an exact match
    // for one refused operation with no journal entry. Full verification
    // never supplies exceptions and still requires one effect per attempt.
    const attempts=effects+refused.length
    assert.equal(scalar(db,'SELECT count(*) n FROM attempts'),attempts)
    assert.equal(scalar(db,'SELECT count(*) n FROM journal'),effects)
    assert.equal(scalar(db,'SELECT count(DISTINCT operation) n FROM attempts'),attempts)
    for(const {index,expectedBefore} of refused){
      const attempt=db.prepare('SELECT owner, expected FROM attempts WHERE operation=?').get('intent-'+index)
      assert.equal(attempt.owner,owner(index%users))
      assert.equal(attempt.expected,expectedBefore)
    }
    assert.equal(scalar(db,`SELECT count(*) n FROM journal j JOIN attempts a USING(owner,operation)
      WHERE a.expected+1=j.revision`),effects)
    const observed=new Uint32Array(users)
    const seen=new Uint8Array(begun)
    const previous=new Uint32Array(users)
    for(const row of db.prepare('SELECT * FROM journal ORDER BY rowid').iterate()){
      const n=Number(row.operation.slice(7))
      assert.ok(Number.isSafeInteger(n)&&n>=0&&n<begun&&row.operation==='intent-'+n)
      assert.equal(seen[n],0)
      seen[n]=1
      assert.ok(['nativeForm','enhancedForm'].includes(select(n,users)))
      assert.equal(row.owner,owner(n%users))
      assert.ok(n+1>previous[n%users])
      previous[n%users]=n+1
      assert.equal(row.revision,++observed[n%users])
    }
    assert.deepEqual(observed,revisions)
    let index=0
    for(const row of db.prepare('SELECT * FROM members ORDER BY rowid').iterate()){
      assert.equal(row.owner,owner(index))
      assert.equal(row.token,'t'+index)
      assert.equal(row.revision,revisions[index++])
    }
    assert.equal(index,users)
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    const activated=visits.reduce((n,v)=>n+Number(v>0),0)
    const shop=new DatabaseSync(store.shop,{readOnly:true})
    try{
      assert.equal(shop.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
      assert.equal(shop.prepare('PRAGMA foreign_key_check').get(),undefined)
      assert.equal(scalar(shop,'SELECT count(*) n FROM sessions'),activated)
      assert.equal(scalar(shop,'SELECT count(*) n FROM pending_shelves'),users-activated)
      assert.equal(scalar(shop,'SELECT count(*) n FROM first_saves'),activated)
      const who=new Map([...sessions].map(([i,token])=>[sessionKey(token),i]))
      for(const {id} of shop.prepare('SELECT id FROM pending_shelves').iterate()){
        const i=who.get(id)
        assert.equal(visits[i],0)
      }
      for(const row of shop.prepare('SELECT session,slug FROM first_saves').iterate()){
        const i=who.get(row.session)
        assert.ok(visits[i]>0)
        assert.equal(row.slug,slug(i))
      }
      const changes=new Uint8Array(users), observedVisits=new Uint32Array(users)
      assert.equal(scalar(shop,'SELECT count(*) n FROM changes'),counts.shopForm??0)
      for(const row of shop.prepare('SELECT * FROM changes ORDER BY rowid').iterate()){
        const i=who.get(row.session)
        assert.ok(i!==undefined)
        assert.equal(row.slug,slug(i))
        changes[i]=1-changes[i]
        observedVisits[i]++
        assert.equal(row.saved,changes[i])
      }
      assert.deepEqual(changes,saved)
      assert.deepEqual(observedVisits,visits)
      assert.equal(scalar(shop,'SELECT count(*) n FROM picks'),saved.reduce((a,b)=>a+b,0))
      for(const row of shop.prepare('SELECT session,slug FROM picks').iterate()){
        const i=who.get(row.session)
        assert.equal(saved[i],1)
        assert.equal(row.slug,slug(i))
      }
    } finally {shop.close()}
    return {activated,executions,effects}
  }

  function verify(){
    assert.equal(active.size,0)
    assert.equal(last.size,0)
    assert.equal(finished,begun)
    verifyProxy(finished)
    const {activated,executions,effects}=verifyEffects()
    return {setup:users,opening,verified:finished,identities:identities.size,preparedSessions:sessions.size,
      shopSessions:activated,firstSaves:activated,
      submitted,forwarded:front.stats.forwardedPosts,executions,
      journal:effects,shopEffects:counts.shopForm??0,counts,statuses,proxy:front.stats}
  }
  // A scheduled visit can catch its own previous request still in flight.
  // Preserve the original identity and position. Wait only for that user's
  // validated outcome before choosing a revision or form intent. A failed
  // predecessor rejects the chain without dispatching another request.
  const last=new Map()
  function next(){
    const n=begun++,i=n%users,mode=select(n,users)
    const previous=last.get(i)
    const turn=previous?previous.then(async()=>{
      const resumedAt=now()
      return {...await issue(n,mode),resumedAt}
    }):issue(n,mode)
    last.set(i,turn)
    const release=()=>{if(last.get(i)===turn)last.delete(i)}
    turn.then(release,release)
    return turn
  }
  return {next,verify,inspect}
}
