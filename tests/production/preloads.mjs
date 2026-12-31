import assert from 'node:assert/strict'

// The packer already requires byte equality for a path present in both
// builds. A script here must also belong to /saved in both manifests.
export function savedAssets({A,B}){
  const assets=new Map()
  for(const [path,size] of Object.entries(A.savedScripts)){
    if(!Object.hasOwn(B.savedScripts,path))continue
    assert.ok(Number.isSafeInteger(size)&&size>0)
    assert.equal(B.savedScripts[path],size)
    assets.set(path,size)
  }
  return assets
}

// On rollback an old tab predicts a route on B, then receives a build
// mismatch from A. Firefox may cancel the speculative fetch as it discards
// that document. Require the exact request and its finished replacement.
// This never removes anything from the proxy's incomplete-response count.
export function verifyPreloads(requests,assets,replica){
  const cancelled=requests.filter(r=>r.failed)
  if(!cancelled.length)return []
  assert.match(replica,/^A-(blood|standalone)$/)
  const ok=r=>r.method==='GET'&&r.status===200&&!r.failed&&
    [r.start,r.response,r.finished].every(Number.isFinite)&&r.start<=r.response&&r.response<=r.finished
  const load=requests.find(r=>r.type==='fetch'&&r.path==='/saved'&&ok(r))
  const document=requests.find(r=>r.type==='document'&&r.path==='/saved'&&ok(r))
  assert.ok(load&&document,'Missing data request or full document during rollback')
  for(const event of [load,document]){
    assert.equal(event.replica,replica)
    assert.equal(event.page,'/records/after-rain')
  }
  assert.ok(load.finished<=document.start)
  const replacements=new Set()
  return cancelled.map(r=>{
    assert.equal(r.method,'GET')
    assert.equal(r.type,'script')
    assert.equal(r.failed,'NS_BINDING_ABORTED')
    assert.equal(r.page,'/records/after-rain')
    assert.match(r.path,/^\/_bless\/[A-Za-z0-9_-]+\.js$/)
    assert.ok(assets.has(r.path),'Unexpected script')
    assert.equal(r.finished,undefined)
    assert.ok(r.status===undefined||r.status===200)
    // Firefox may start the document GET before notifying us that it
    // cancelled the old page's prediction. Bound the start by the GET
    // and the cancellation by the first response event, without a timer.
    assert.ok([r.start,r.stop].every(Number.isFinite)&&load.start<=r.start&&r.start<=document.start&&
      r.start<=r.stop&&load.response<=r.stop&&r.stop<=document.response,
      'Unexpected browser sequence '+JSON.stringify({load,r,document}))
    const next=requests.find(other=>other.start>=document.response&&other.path===r.path&&
      other.type==='script'&&other.page==='/saved'&&ok(other))
    assert.ok(next&&!replacements.has(next),'No matching completed script in the replacement page')
    assert.equal(next.replica,'assets')
    assert.equal(next.bytes,assets.get(r.path))
    replacements.add(next)
    return {path:r.path,reason:r.failed,documentStatus:document.status,scriptStatus:next.status,
      overlap:r.stop>document.start,events:[load,r,document,next],
      replacementMs:Math.round((next.finished-r.stop)*1000)/1000}
  })
}
