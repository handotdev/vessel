// Exercise the format-1 writer directly. These tests use small generated
// files and never need a compiler, private runtime archive or network.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {closeSync,mkdtempSync,openSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync,writeSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {crc32,gzipSync} from 'node:zlib'
import {asset,payload,ranges,textItem} from '../tools/npm/sdk/src/standalone/payload.mjs'
import {embeddedRoutes} from '../packages/blessjs/src/standalone/manifest.mjs'
import {assemble,checkDestination,prepareHost} from '../tools/npm/sdk/src/standalone/executable.mjs'

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'vessel-pack-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

function pages(html,gzip,json){
  return {version:1,id:'1234567890abcdef',dev:false,assets:[],prerenderBytes:html.length+gzip.length+json.length,
    routes:[{id:'page',pattern:'/docs/[slug]',kind:'page',prerender:true,browser:{},server:[]}],
    prerendered:[{path:'/docs/café',route:'page',html:{bytes:html.length,gzip:gzip.length},json:{bytes:json.length}}]}
}

test('the SDK can plan snapshot ranges without reading any of the archive',t=>{
  const dir=fixture(t)
  const html=Buffer.alloc(8192,97),gzip=gzipSync(html),json=Buffer.from('{"ok":true}')
  const manifest=pages(html,gzip,json)
  const items=[],info={}
  const {embedPages}=embeddedRoutes(manifest)
  embedPages(dir,items,info,(file,size)=>{
    assert.equal(file,join(dir,'prerender.bin'))
    assert.equal(size,manifest.prerenderBytes)
    return (offset,length,encoded=false)=>({offset,length,encoded})
  })
  assert.deepEqual(items,[
    {offset:0,length:html.length,encoded:false},
    {offset:html.length,length:gzip.length,encoded:true},
    {offset:html.length+gzip.length,length:json.length,encoded:false}
  ])
  assert.deepEqual(info.prerender,{pages:1,bytes:manifest.prerenderBytes})
})

const block=1024*1024
const sha256=data=>createHash('sha256').update(data).digest('hex')
const prefix=[Buffer.from('routes'),Buffer.from('js'),Buffer.from('license'),Buffer.from('metadata')]

// Format 1, built without the production writer.
function encode(items){
  const blocks=[]
  for(const bytes of items){
    const head=Buffer.alloc(4)
    head.writeUInt32LE(bytes.length)
    blocks.push(head,bytes,Buffer.from([0]))
  }
  return Buffer.concat(blocks)
}

function flatten(plan){
  const parts=[]
  let at=0
  plan.each((bytes,position)=>{
    assert.equal(position,at)
    assert.ok(bytes.length>0&&bytes.length<=block)
    parts.push(Buffer.from(bytes))
    at+=bytes.length
  })
  assert.equal(at,plan.length)
  return Buffer.concat(parts)
}

test('snapshot records keep the original routes, offsets and format across both writers',t=>{
  const dir=fixture(t)
  const html=Buffer.alloc(16384,120),gzip=gzipSync(html),json=Buffer.from('{"data":"Café"}')
  const manifest=pages(html,gzip,json)
  const file=join(dir,'prerender.bin'),source=Buffer.concat([html,gzip,json])
  writeFileSync(file,source)
  const frozen=embeddedRoutes(manifest),current=embeddedRoutes(manifest)
  const a=[...prefix],b=[...prefix],metaA={},metaB={}
  frozen.embedPages(dir,a,metaA)
  current.embedPages(dir,b,metaB,ranges)
  assert.deepEqual(current.lines,frozen.lines)
  assert.deepEqual(metaA,metaB)
  assert.equal(a[5][9],255)
  assert.ok(flatten(payload(b)).equals(encode(a)))
  assert.ok(readFileSync(file).equals(source))
})

test('boundaries, binary zeros and gzip OS changes survive both passes',t=>{
  const dir=fixture(t),file=join(dir,'encoded')
  const gzip=gzipSync('body'),canonical=Buffer.from(gzip)
  gzip[9]=3
  canonical[9]=255
  writeFileSync(file,gzip)
  const source=ranges(file,gzip.length,'/sample')
  const encoded=source(0,gzip.length,true)
  const empty=Buffer.alloc(0)
  for(const left of [0,1,3,4,5,9,13,14,15,4+gzip.length,5+gzip.length]){
    const pad=Buffer.alloc(block-encode(prefix).length-5-left,0x8a)
    const plan=payload([...prefix,pad,encoded,empty],block)
    const want=encode([...prefix,pad,canonical,empty])
    assert.equal(plan.count,7)
    assert.ok(flatten(plan).equals(want),'boundary '+left)
    assert.ok(flatten(plan).equals(want),'verification boundary '+left)
  }
  assert.ok(readFileSync(file).equals(gzip))
})

test('split source strings match UTF-8 encoding even at code point boundaries',()=>{
  for(const width of [64,65,70,97,131,1024]){
    for(const text of ['', 'Hello', 'Café 水 🫧'.repeat(126), 'unpaired \\ud800 and \\udc00']){
      const items=prefix.concat(textItem(text))
      assert.ok(flatten(payload(items,width)).equals(encode(prefix.concat(Buffer.from(text)))))
    }
  }
  assert.throws(()=>payload(prefix,0),/window/)
  assert.throws(()=>payload(prefix,Number.MAX_SAFE_INTEGER),/window/)
})

test('changed files, bad lengths, links and nonstandard gzip cannot enter an image',t=>{
  const dir=fixture(t),path=join(dir,'asset')
  const bytes=Buffer.from('not compressed'.repeat(10))
  const source=ranges(path,bytes.length,'/file')
  writeFileSync(path,bytes)
  const run=(item)=>flatten(payload([...prefix,item]))
  assert.throws(()=>run(source(0,bytes.length,true)),/Unexpected gzip/)
  assert.throws(()=>run(source(0,8,true)),/Unexpected gzip/)
  assert.throws(()=>run(source(-1,8)),/Asset changed/)
  assert.throws(()=>run(source(9,bytes.length)),/Asset changed/)
  assert.throws(()=>run(source(0,0.5)),/length/)
  assert.throws(()=>run(ranges(path,1,'/file')(0,1)),/Asset changed/)
  assert.throws(()=>run(ranges(path,bytes.length+1)(0,1)),/Prerendered pages changed/)
  const copy=join(dir,'copy')
  renameSync(path,copy)
  writeFileSync(path,bytes)
  assert.throws(()=>run(source(0,bytes.length)),/Asset changed/)
  const link=join(dir,'link')
  symlinkSync(copy,link)
  assert.throws(()=>run(ranges(link,bytes.length,'/file')(0,1)))
  assert.throws(()=>run(ranges(dir,0,'/file')(0,0)),/Asset changed/)
})

test('reject excessive inventories before opening assets or allocating the output',()=>{
  const empty=Buffer.alloc(0)
  const missing=ranges('never-open-this',1024**3)
  assert.throws(()=>payload([...prefix,missing(0,1024**3)]),/exceeds 1 GiB/)
  assert.throws(()=>payload(Array(131073).fill(empty)),/131072/)
  assert.throws(()=>payload(prefix.slice(0,3)),/requires 4/)
  assert.equal(payload(Array(131072).fill(empty)).length,5*131072)
})

// A synthetic host only tests the format. No generated bytes are executed.
function prepare(t){
  const dir=fixture(t)
  const host=Buffer.alloc(4096),marker=Buffer.from('BLESS-SINGLE-EXECUTABLE!')
  const file=join(dir,'fixture'),tmp=join(dir,'image')
  host.writeUInt32LE(0x464c457f)
  marker.copy(host,84)
  const descriptor={sha256:sha256(host),locator:84}
  writeFileSync(file,host)
  const ready=prepareHost(file,tmp,false,descriptor)
  return {dir,host,file,tmp,descriptor,ready,slot:84+marker.length}
}

for(const size of [0,block+37])test('assemble and verify '+size+' asset bytes with no format change',t=>{
  const {dir,host,file,tmp,descriptor,ready,slot}=prepare(t)
  const bytes=Buffer.alloc(size,0x13),path=join(dir,'blob')
  writeFileSync(path,bytes)
  const plan=payload([...prefix,ranges(path,size,'/blob')(0,size)],block)
  const result=assemble(tmp,plan,false,descriptor,ready)
  const data=encode([...prefix,bytes])
  const expected=Buffer.concat([host,data])
  expected.writeUInt32LE(1,slot)
  expected.writeUInt32LE(5,slot+4)
  expected.writeBigUInt64LE(BigInt(host.length),slot+8)
  expected.writeBigUInt64LE(BigInt(data.length),slot+16)
  expected.writeUInt32LE(crc32(data),slot+24)
  assert.ok(readFileSync(tmp).equals(expected))
  assert.ok(readFileSync(file).equals(host))
  assert.deepEqual(result,{hostBytes:host.length,bytes:expected.length,sha256:sha256(expected),payload:crc32(data)})
  checkDestination(tmp,descriptor.locator)
})

test('a changed source or output stops the final comparison',t=>{
  for(const target of ['input','output','truncated']){
    const {dir,tmp,descriptor,ready}=prepare(t)
    const file=join(dir,'data'),size=block+11
    writeFileSync(file,Buffer.alloc(size))
    const plan=payload([...prefix,ranges(file,size,'/data')(0,size)],block)
    const original=plan.each
    let calls=0
    plan.each=fn=>{
      if(++calls===2){
        if(target==='output'){
          const fd=openSync(tmp,'r+')
          try{writeSync(fd,Buffer.of(255),0,1,4096+block+1)}finally{closeSync(fd)}
        }else writeFileSync(target==='input'?file:tmp,'changed')
      }
      original(fn)
    }
    const errors={input:/Asset changed/,output:/Packaging changed/,truncated:/Truncated executable/}
    assert.throws(()=>assemble(tmp,plan,false,descriptor,ready),errors[target])
    assert.equal(calls,2)
  }
})

test('public validators cover the bytes copied into the image, even across packing windows',t=>{
  const dir=fixture(t)
  for(const [name,gzip,bytes] of [
    ['empty',false,Buffer.alloc(0)],
    ['clip',false,Buffer.alloc(65537,87)],
    ['copy',true,gzipSync(Buffer.alloc(25291,77))]
  ]){
    const file=join(dir,name),digest=sha256(bytes)
    writeFileSync(file,bytes)
    const pack=hash=>flatten(payload([...prefix,asset(file,bytes.length,'/'+name,gzip,hash)],73))
    const normalized=Buffer.from(bytes)
    if(gzip)normalized[9]=255
    assert.ok(pack(digest).equals(encode([...prefix,normalized])))
    assert.throws(()=>pack('invalid'),/Asset changed/)
    assert.throws(()=>pack('0'.repeat(64)),/Asset changed/)
    if(bytes.length){
      bytes[bytes.length-1]^=1
      writeFileSync(file,bytes)
      assert.throws(()=>pack(digest),/Asset changed/)
    }
  }
})
