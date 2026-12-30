// The comparison assigns A/B by release. The proxy assigns them by
// lifecycle. A is stable and B is withdrawn with a form in flight.
import assert from 'node:assert/strict'

const needsWriter=mode=>mode==='browser'||mode==='saves'
export function livePlan(releases,mode,direction=needsWriter(mode)?'upgrade':'rollback',full=false){
  assert.ok(!full||mode==='saves','Use --full only with saves')
  assert.ok(['browser','saves','pilot','soak'].includes(mode))
  assert.ok(['upgrade','rollback'].includes(direction),'Choose upgrade or rollback')
  if(needsWriter(mode))assert.equal(direction,'upgrade','This check needs the standalone writer in slot B')
  const previous=releases.A,current=releases.B
  assert.notEqual(previous.sdk,current.sdk,'A live transition requires different SDKs')
  assert.equal(current.verified.verified,true)
  assert.equal(current.verified.prerenderDisabled,true)
  assert.equal(current.verified.prerendered,0)
  assert.equal(current.verified.build,current.embeddedId)
  assert.equal(current.verified.sha256,current.executable)
  assert.notEqual(previous.id,current.embeddedId)
  const old={release:'A',version:previous.version,engine:'blood',build:previous.id}
  const next={release:'B',version:current.version,engine:'standalone',build:current.embeddedId,executable:current.executable}
  const slots=direction==='upgrade'?{A:old,B:next}:{A:next,B:old}
  if(mode==='saves')return {direction,slots,config:full?
    {mode,users:10000,rate:320,limit:64}:{mode,users:512,rate:128,limit:48}}
  const config=mode==='browser'?undefined:{mode:'soak',engine:slots.A.engine,peer:slots.B.engine,mix:'shop',
    ...(mode==='pilot'?{rate:80,users:64,seconds:20,warm:2,cycles:2,limit:16,cooldown:12}:
      {rate:320,users:10000,seconds:3600,warm:5,cycles:120,limit:64,cooldown:12})}
  return {direction,slots,config}
}

export function assignSlots(builds,slots){
  const result={}
  for(const name of ['A','B']){
    const {release,engine,build}=slots[name]
    const input=builds[release]
    const id=engine==='standalone'?input.embeddedId:input.id
    assert.equal(input.name,release)
    assert.equal(id,build,'The serving build differs from the measured release')
    result[name]={...input,name,id}
  }
  return result
}

// Fresh compiles can take different amounts of time. Every other field
// must describe the exact pair that served the measured traffic.
export function matchLiveBuilds(measured,rebuilt){
  for(const field of ['node','target','runtime','live'])
    assert.deepEqual(measured[field],rebuilt[field],field)
  const identity=({buildMs,regularBuildMs,...build})=>build
  for(const key of ['A','B'])
    assert.deepEqual(identity(measured.builds[key]),identity(rebuilt.builds[key]),'Changed build '+key)
}
