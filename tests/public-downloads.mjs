// Both native servers and the Node adapter must agree on complete bytes.
import assert from 'node:assert/strict'
import { get } from 'node:http'
import { once } from 'node:events'
import { connect } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

export function downloadFiles() {
  const video = Buffer.alloc(3*1024*1024+137)
  for (let at=0;at+4<=video.length;at+=4) video.writeUInt32LE(at,at)
  return new Map([['movie.mp4',video],['book.pdf',video.subarray(23,100034)]])
}

export async function checkRanges(url,media,engine) {
  for (const [file,bytes] of media) {
    // Use node:http to exercise repeated fields without folding them first.
    async function request(range,extra={},method='GET') {
      const res = await new Promise((resolve,reject)=>{
        const headers = {range,'accept-encoding':'gzip',...extra}
        get(url+'/'+file,{headers,method,signal:AbortSignal.timeout(10000)},resolve).on('error',reject)
      })
      const chunks = []
      for await (const chunk of res) chunks.push(chunk)
      assert.equal(res.headers['x-bless-engine'],engine)
      if(engine==='standalone')assert.match(res.headers['x-vessel-request-id'],/^[1-9][0-9]*$/)
      assert.equal(res.headers['accept-ranges'],'bytes')
      assert.equal(res.headers['content-encoding'],undefined)
      return {code:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}
    }
    const a = await request('bytes=0-65536')
    assert.equal(a.code,206)
    const tag = a.headers.etag
    assert.match(tag,/^"[A-Za-z0-9_-]+"$/)
    const b = await request('bytes=65537-',{'if-range':tag,'if-match':['"other"',tag]})
    assert.equal(b.code,206)
    assert.equal(b.headers['content-range'],'bytes 65537-'+(bytes.length-1)+'/'+bytes.length)
    assert.ok(Buffer.concat([a.body,b.body]).equals(bytes))
    const head = await request('bytes=0-0',{},'HEAD')
    assert.equal(head.code,200)
    assert.equal(head.body.length,0)
    assert.equal(head.headers['content-range'],undefined)
    assert.equal(Number(head.headers['content-length']),bytes.length)
    for (const [range,extra] of [
      ['bytes=999999999999999999999-999999999999999999998',{}],
      [['bytes=0-0','bytes=-10'],{}],['bytes=10-',{'if-range':[tag,tag]}],
      ['bytes=0-0',{'if-range':'W/'+tag}],['bytes=1-2,3-4',{}]
    ]) {
      const fallback = await request(range,extra)
      assert.equal(fallback.code,200)
      assert.equal(fallback.headers['content-range'],undefined)
      assert.ok(fallback.body.equals(bytes))
    }
    const past = await request('bytes='+'9'.repeat(1000)+'-')
    assert.equal(past.code,416)
    assert.equal(past.body.length,0)
    assert.equal(past.headers['content-range'],'bytes */'+bytes.length)
    assert.equal((await request('bytes=-0',{'if-match':'W/'+tag})).code,412)
    assert.equal((await request('bytes=-0',{'if-none-match':['"other"','W/'+tag]})).code,304)
    if(file==='movie.mp4')await pipeline(url,file,bytes,engine,tag)
    // Vary both alignment and end position for in-memory and disk sources.
    for (let i=1;i<=24;i++) {
      const first = i*104729 % bytes.length
      const last = first + i*8191 % 131071
      const part = await request('bytes='+first+'-'+last)
      assert.equal(part.code,206)
      assert.equal(part.headers.etag,tag)
      assert.equal(Number(part.headers['content-length']),part.body.length)
      assert.ok(part.body.equals(bytes.subarray(first,last+1)))
      assert.equal(part.headers['content-range'],'bytes '+first+'-'+(first+part.body.length-1)+'/'+bytes.length)
    }
  }
}

// Keep the next response behind a partial write. A stale cursor would splice
// media bytes into the next response or truncate the following download.
async function pipeline(url,file,bytes,engine,tag) {
  const cases = [
    ['Range: bytes=31-2500111',206,bytes.subarray(31,2500112)],
    ['If-None-Match: '+tag,304,Buffer.alloc(0)],
    ['Range: bytes=-13',206,bytes.subarray(-13)],
    ['If-Match: "old"',412,Buffer.alloc(0)],
    ['Range: bytes='+bytes.length+'-',416,Buffer.alloc(0)],
    ['Range: bytes=5-27',206,bytes.subarray(5,28)],
    ['If-Range: '+tag,200,bytes]
  ]
  const socket=connect(Number(new URL(url).port),'127.0.0.1')
  socket.setTimeout(15000,()=>socket.destroy(Error('Public download stalled')))
  try {
    await once(socket,'connect')
    const lines=cases.map(([fields],i)=>
      'GET /'+file+' HTTP/1.1\r\nHost: localhost\r\n'+fields+'\r\n'+
      (i===cases.length-1?'Connection: close\r\n':'')+'\r\n')
    socket.write(lines.join(''))
    const parts=[]
    let size=0
    for await(const part of socket){
      if(!size)await delay(30)
      size+=part.length
      assert.ok(size<bytes.length*3)
      parts.push(part)
    }
    const all=Buffer.concat(parts),ids=new Set()
    let start=0
    for(const [,status,want] of cases){
      const split=all.indexOf('\r\n\r\n',start)
      assert.ok(split>start)
      const head=all.toString('ascii',start,split)
      assert.equal(Number(head.split(' ',2)[1]),status)
      assert.equal(head.match(/^x-bless-engine: (.+)$/im)?.[1],engine)
      assert.equal(head.match(/^etag: (.+)$/im)?.[1],tag)
      if(status!==304)assert.equal(Number(head.match(/^content-length: (\d+)$/im)?.[1]),want.length)
      if(engine==='standalone'){
        const id=head.match(/^x-vessel-request-id: ([1-9]\d*)$/im)?.[1]
        assert.ok(id&&!ids.has(id))
        ids.add(id)
      }
      start=split+4
      assert.ok(all.subarray(start,start+want.length).equals(want))
      start+=want.length
    }
    assert.equal(start,all.length)
  }finally{socket.destroy()}
}

// Switch between every ordered pair of engines on successive builds.
// One file stays unchanged and another changes without changing length.
// A client can keep a partial download only if the validator still matches.
export async function checkReplacement(server,engine,letter,priorTags){
  async function get(file,headers,code,body){
    const reply=await server.get('/'+file,{headers})
    assert.equal(reply.headers.get('x-bless-engine'),engine)
    assert.equal(reply.status,code)
    assert.equal(await reply.text(),body)
    if(code!==206)assert.equal(reply.headers.get('content-range'),null)
    return reply.headers
  }
  const text='original text'
  const bytes=letter.repeat(8192)
  const range='bytes=4-12'
  const stable=(await get('readme.txt',{},200,text)).get('etag')
  const part=await get('sample.bin',{range},206,bytes.slice(4,13))
  const changed=part.get('etag')
  assert.equal(part.get('content-range'),'bytes 4-12/8192')
  for(const tag of [stable,changed])assert.match(tag,/^"[A-Za-z0-9_-]{43}"$/)
  assert.notEqual(stable,changed)
  for(const [prior,old] of priorTags){
    assert.notEqual(changed,old.changed)
    const full=await get('sample.bin',{range,'if-range':old.changed},200,bytes)
    assert.equal(full.get('etag'),changed)
    await get('sample.bin',{'if-none-match':old.changed},200,bytes)
    await get('sample.bin',{range,'if-match':old.changed},412,'')
    // Executables use content tags. A freshly pinned disk file can have
    // a new identity even if its bytes are unchanged.
    if(engine==='standalone'&&prior==='standalone')assert.equal(stable,old.stable)
    const match=stable===old.stable
    const cached=await get('readme.txt',{'if-none-match':old.stable},match?304:200,match?'':text)
    assert.equal(cached.get('etag'),stable)
    const tail=await get('readme.txt',{range,'if-range':old.stable},match?206:200,match?text.slice(4,13):text)
    assert.equal(tail.get('etag'),stable)
    if(match)assert.equal(tail.get('content-range'),'bytes 4-12/13')
  }
  return {stable,changed}
}
