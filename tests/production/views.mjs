// Take expected prices, tracks and catalog order from the fixture on
// disk. A consistent mistake on the first GET must fail the check too.
import assert from 'node:assert/strict'
import { releases } from '../../examples/shop/lib/seed.server.ts'

const bySlug=new Map(releases.map(record=>[record.slug,record]))
const records=releases.map(({slug,title,artist,genre,year,price,tracks})=>({
  slug,title,artist,genre,year,price,format:tracks.length===4?'12″ EP':'LP'
}))
assert.equal(bySlug.size,12)
const slugs=records.map(record=>record.slug)

export function verifyShopData(mode,data,initial,slug){
  if(mode==='detail'){
    assert.ok(bySlug.has(slug))
    assert.deepEqual(data,{...bySlug.get(slug),initial})
  }else if(mode==='saved'){
    assert.deepEqual(data,{records,initial})
  }else{
    assert.ok(mode==='shopHtml'||mode==='homeData')
    assert.deepEqual(data,{records,initial,query:'',genre:'',testing:false})
  }
}

// This particular app's shared React layout hydrates both pages. Verify
// that hydration gets exactly the data already checked in the visible UI.
export function verifySnapshot(html,build,member,picks){
  const tag=/<script id="__bless" type="application\/json"[^>]*>([^<]+)<\/script>/g
  const first=tag.exec(html)
  assert.ok(first,'Missing shop hydration data')
  assert.equal(tag.test(html),false,'Duplicate hydration data')
  const state=JSON.parse(first[1])
  assert.equal(state.build,build)
  assert.equal(state.actionData,undefined)
  if(member){
    assert.deepEqual(state.data,member)
    assert.ok(html.includes('name="revision" value="'+member.revision+'"'))
  }else{
    verifyShopData('shopHtml',state.data,picks)
    assert.deepEqual([...html.matchAll(/<li data-slug="([^"]+)"/g)].map(match=>match[1]),slugs)
  }
}
