// Installed as src/standalone/executable.mjs. Patch a private clone of the
// host, leaving the vendor template and the last successful build untouched.
import {readFileSync,closeSync,openSync,readSync,writeSync,constants,lstatSync,fstatSync,copyFileSync,chmodSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {crc32} from 'node:zlib'

// Format 1 is shared with early executables. A name change is not a new ABI.
const marker=Buffer.from('BLESS-SINGLE-EXECUTABLE!')
const block=256*1024
const width=marker.length+28
const maxHost=128*1024*1024
const maxData=1024**3
const load=(fd,offset,n,scratch)=>{
  const b=scratch?scratch.subarray(0,n):Buffer.allocUnsafe(n)
  for(let i=0;i<n;){
    const got=readSync(fd,b,i,n-i,offset+i)
    if(!got)throw Error('Truncated executable at offset '+(offset+i))
    i+=got
  }
  return b
}
function store(fd,at,data){
  for(let i=0;i<data.length;){
    const n=writeSync(fd,data,i,data.length-i,at+i)
    if(!n)throw Error('Incomplete executable write')
    i+=n
  }
}

function windows(fd,at,n,apply,buf=Buffer.allocUnsafe(Math.min(n,block))){
  for(let pos=0;pos<n;){
    const k=readSync(fd,buf,0,Math.min(n-pos,block),at+pos)
    if(!k)throw Error('Truncated executable')
    apply(buf.subarray(0,k),pos)
    pos+=k
  }
}
function checksum(fd,length){
  const h=createHash('sha256')
  windows(fd,0,length,bytes=>h.update(bytes))
  return h.digest('hex')
}
function locate(fd,size,hint,hash){
  if(!hash&&Number.isSafeInteger(hint)&&hint>0&&hint+width<=size&&load(fd,hint,marker.length).equals(marker))return hint
  // Templates can use different offsets. Look ahead across block boundaries
  // while hashing each host byte exactly once, even after finding the slot.
  const end=Math.min(size,maxHost)
  const scratch=Buffer.allocUnsafe(Math.min(end,block+marker.length-1))
  let at=-1
  for(let base=0;base<end;base+=block){
    const bytes=load(fd,base,Math.min(end-base,at<0?scratch.length:block),scratch)
    hash?.update(bytes.subarray(0,block))
    if(at>=0)continue
    const pos=bytes.indexOf(marker)
    if(pos>=0&&base+pos+width<=end){
      at=base+pos
      if(!hash)return at
    }
  }
  return at
}
function hasPayload(fd,hint,report){
  const size=fstatSync(fd).size
  if(size<width+64||size>maxHost+maxData+(64<<20))return false
  const signature=load(fd,0,4).readUInt32LE(0)
  if(signature!==0xfeedfacf&&signature!==0x464c457f)return false
  const host=report?report.hostBytes:size
  if(report&&(!Number.isSafeInteger(host)||host<width||host>maxHost||host>=size))return false
  const hash=report?createHash('sha256'):undefined
  const at=locate(fd,host,hint,hash)
  if(at<=0)return false
  const slot=load(fd,at+marker.length,28)
  const count=slot.readUInt32LE(4),start=Number(slot.readBigUInt64LE(8)),length=Number(slot.readBigUInt64LE(16))
  if(slot.readUInt32LE(0)!==1||count<4||count>131072||start<at+width||start>maxHost||
    length<5*count||length>maxData||start+length>size)return false
  if(report){
    const {bytes,hostBytes,output,sha256,payload,hostSha256,inputs,totalMs,...info}=report
    if(start!==hostBytes||payload!==slot.readUInt32LE(24))return false
    // The fourth entry is the exact build metadata before assembly.
    // Bound reads by the trusted report, never a length from the copy.
    const offset=start+info.sizes.routes+info.sizes.server+info.sizes.licenses+15
    const meta=Buffer.from(JSON.stringify(info,null,2)+'\n')
    if(!Number.isSafeInteger(offset)||offset<start||offset+5+meta.length>start+length||
      load(fd,offset,4).readUInt32LE(0)!==meta.length||!load(fd,offset+4,meta.length).equals(meta))return false
  }
  let sum=0
  windows(fd,start,length,chunk=>{
    sum=crc32(chunk,sum)
    hash?.update(chunk)
  })
  if(slot.readUInt32LE(24)!==sum)return false
  if(!report)return true
  // The final digest includes the platform signature past the payload.
  windows(fd,start+length,size-start-length,chunk=>hash.update(chunk))
  return hash.digest('hex')===report.sha256
}
export function checkDestination(dest,hint){
  const stat=lstatSync(dest,{throwIfNoEntry:false})
  if(!stat)return
  if(stat.isFile()){
    const fd=openSync(dest,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try{if(hasPayload(fd,hint))return}
    finally{closeSync(fd)}
  }
  throw Error('Refusing to replace an unrelated file, incomplete executable, directory or link at '+dest+'. Move it before building.')
}

function extendLinkEdit(fd,bytes){
  const intro=load(fd,0,32)
  if(intro.readUInt32LE()!==0xfeedfacf)throw Error('Unsupported macOS host format.')
  const size=intro.readUInt32LE(20)
  if(!size||size>1<<20)throw Error('Invalid Mach-O load command size.')
  const commands=load(fd,32,size)
  for(let at=0;at+8<=size;){
    const n=commands.readUInt32LE(at+4)
    if(n<8||n>size-at)throw Error('Invalid Mach-O command.')
    if(n>=72&&commands.readUInt32LE(at)===25&&commands.toString('ascii',at+8,at+18)==='__LINKEDIT'){
      const length=bytes-Number(commands.readBigUInt64LE(at+40))
      if(length<0)throw Error('Invalid __LINKEDIT offset.')
      commands.writeBigUInt64LE(BigInt(length),at+48)
      commands.writeBigUInt64LE(BigInt(Math.ceil(length/16384)*16384),at+32)
      store(fd,32+at+32,commands.subarray(at+32,at+56))
      return
    }
    at+=n
  }
  throw Error('Missing __LINKEDIT segment in macOS host.')
}

// On macOS the clone flag can fall back to a slow file-and-metadata copy.
// Copy just the pinned bytes in bounded blocks. The checksum below still
// reads the completed private copy before codesign or any patching.
function copyHost(template,tmp) {
  if (process.platform !== 'darwin')
    return copyFileSync(template,tmp,constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE)
  const src = openSync(template,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const file = fstatSync(src)
    if (!file.isFile() || !file.size || file.size > maxHost) throw Error('Invalid standalone runtime.')
    const out = openSync(tmp,'wx',0o600)
    try { windows(src,0,file.size,(bytes,at)=>store(out,at,bytes)) }
    finally { closeSync(out) }
  } finally { closeSync(src) }
}

// Carry the identity of the private copy across the build. A worker may
// prepare it before linking completes, but another file must never be used.
function identity(stat){
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':')
}

// Prefetch also verifies a cache hit with no private copy. Read the same
// regular file through to the end and reject a replacement during hashing.
export function hostChecksum(file){
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const before=fstatSync(fd,{bigint:true})
    if(!before.isFile()||!before.size||Number(before.size)>maxHost)throw Error('Invalid standalone runtime.')
    const hash=checksum(fd,Number(before.size))
    if(identity(before)!==identity(fstatSync(fd,{bigint:true}))||
      identity(before)!==identity(lstatSync(file,{bigint:true})))
      throw Error('The runtime changed during verification.')
    return hash
  }finally{closeSync(fd)}
}

export function prepareHost(template,tmp,mac,descriptor){
  copyHost(template,tmp)
  chmodSync(tmp,0o755)
  const fd=openSync(tmp,constants.O_RDONLY|constants.O_NOFOLLOW)
  try{
    if(checksum(fd,fstatSync(fd).size)!==descriptor.sha256)
      throw Error('The native host checksum does not match its build metadata. Remove the damaged runtime cache entry and run npx vessel runtime again.')
  }finally{closeSync(fd)}
  if(mac)execFileSync('/usr/bin/codesign',['--remove-signature',tmp],{stdio:'pipe'})
  return identity(lstatSync(tmp,{bigint:true}))
}

export function assemble(tmp,{each,count,length},mac,descriptor,expected){
  const sign=(...args)=>execFileSync('/usr/bin/codesign',[...args,tmp],{stdio:'pipe'})
  let fd=openSync(tmp,constants.O_RDWR|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  let hostBytes
  let payload=0,retained
  try{
    const stat=fstatSync(fd,{bigint:true})
    if(!stat.isFile()||identity(stat)!==expected)throw Error('The prepared runtime changed during the build.')
    hostBytes=Number(stat.size)
    const at=locate(fd,hostBytes,descriptor.locator)
    if(at<0||hostBytes>maxHost)throw Error('Incompatible Vessel native host. Reinstall the standalone distribution.')
    each((bytes,position)=>{
      store(fd,hostBytes+position,bytes)
      payload=crc32(bytes,payload)
      if(bytes.length===length)retained=bytes
    })
    const slot=Buffer.alloc(28)
    slot.writeUInt32LE(1)
    slot.writeUInt32LE(count,4)
    slot.writeBigUInt64LE(BigInt(hostBytes),8)
    slot.writeBigUInt64LE(BigInt(length),16)
    slot.writeUInt32LE(payload,24)
    store(fd,at+marker.length,slot)
    if(mac)extendLinkEdit(fd,hostBytes+length)
  }finally{closeSync(fd)}
  if(mac){
    sign('-s','-','--timestamp=none','--identifier','org.vessel.app')
    sign('--verify','--strict')
  }
  fd=openSync(tmp,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    // Hash the final host, checked payload and signature in the same pass.
    // The bytes in the build report are the ones we compared after signing.
    const before=fstatSync(fd,{bigint:true})
    const size=Number(before.size),end=hostBytes+length
    if(!before.isFile()||size<end)throw Error('Packaging changed the embedded data.')
    const hash=createHash('sha256'),scratch=Buffer.allocUnsafe(block)
    const update=bytes=>hash.update(bytes)
    windows(fd,0,hostBytes,update,scratch)
    let checked=0
    const verify=(bytes,position)=>{
      if(position!==checked)throw Error('Nonsequential payload verification.')
      windows(fd,hostBytes+position,bytes.length,(part,at)=>{
        if(!part.equals(bytes.subarray(at,at+part.length)))throw Error('Packaging changed the embedded data.')
        update(part)
      },scratch)
      checked+=bytes.length
    }
    if(retained)verify(retained,0)
    else each(verify)
    if(checked!==length)throw Error('Incomplete payload verification.')
    windows(fd,end,size-end,update,scratch)
    if(identity(before)!==identity(fstatSync(fd,{bigint:true}))||
      identity(before)!==identity(lstatSync(tmp,{bigint:true})))
      throw Error('The executable changed during verification.')
    return {bytes:size,hostBytes,sha256:hash.digest('hex'),payload}
  }finally{closeSync(fd)}
}

// Compare with the trusted local build outputs. A copy can have any name.
// No process execution or runtime cache is needed, including for cross-builds.
export function verifyExecutable(file,target,version,launch=false){
  function read(name){
    const path='.vessel/build/'+name+'.json'
    if(!lstatSync(path,{throwIfNoEntry:false})?.isFile())
      throw Error('Missing '+path+'. Run npx vessel build --standalone first.')
    return JSON.parse(readFileSync(path,'utf8'))
  }
  const manifest=read('manifest'),r=read('standalone')
  const pins=JSON.parse(readFileSync(new URL('../../bin/runtimes.json',import.meta.url)))
  const {name,build,bytes,hostSha256,sha256}=r
  if(!Object.hasOwn(pins,r.target)||hostSha256!==pins[r.target].hostSha256||
    r.version!==version||r.engine!=='standalone'||r.format!==1||build!==manifest.id||
    r.routes!==manifest.routes?.length||r.files!==manifest.assets?.length||
    (r.prerender?.pages??0)!==(manifest.prerendered?.length??0)||
    !/^[a-f0-9]{16}$/.test(build)||!/^[a-f0-9]{64}$/.test(sha256)||
    !r.sizes||!Number.isSafeInteger(bytes)||bytes<=0||bytes>maxHost+maxData+(64<<20)||
    typeof name!=='string'||!/^[a-z0-9_][a-z0-9._-]*$/i.test(name)||r.output!=='dist/'+name)
    throw Error('Standalone report differs from the current build or runtime. Run npx vessel build --standalone again.')
  if(target!==undefined&&target!==r.target)
    throw Error('Expected a different target. This executable was built for '+r.target+'.')
  file??=r.output
  if(!lstatSync(file,{throwIfNoEntry:false})?.isFile())throw Error('Expected a regular executable file.')
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const before=fstatSync(fd,{bigint:true})
    if(!before.isFile()||!(before.mode&0o111n))throw Error('Expected a file with executable permissions.')
    if(Number(before.size)!==bytes)throw Error('File size differs from the build report.')
    if(!hasPayload(fd,undefined,r)||
      identity(before)!==identity(fstatSync(fd,{bigint:true}))||
      identity(before)!==identity(lstatSync(file,{bigint:true})))
      throw Error('Executable checksum or contents changed since the build.')
    return {verified:true,target:r.target,version,build,bytes,sha256,hostSha256,...(launch&&{output:r.output}),runtime:pins[r.target].version,
      prerendered:r.prerender?.pages??0,prerenderDisabled:r.prerender?.disabled===true}
  }finally{closeSync(fd)}
}
