// Each item is a small buffer or a range of a private build file. Keep
// one archive open across adjacent page entries. One SDK build owns these
// objects through writing and the independent post-signing comparison.
import {createHash} from 'node:crypto'
import {closeSync,constants,fstatSync,openSync,readSync} from 'node:fs'

const limit=1024**3
const inlineBytes=24*1024*1024
const encoder=new TextEncoder()

export function textItem(text){
  return {text,length:Buffer.byteLength(text)}
}

export function ranges(file,size,name){
  const source={file,size,name,changed:name?'Asset changed during packaging at '+name:'Prerendered pages changed during packaging.'}
  return (offset,length,gzip=false)=>({source,offset,length,gzip})
}

export function asset(file,size,name,gzip=false,digest){
  const item=ranges(file,size,name)(0,size,gzip)
  if(digest!==undefined){
    if(typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))throw Error(item.source.changed)
    item.digest=digest
  }
  return item
}

function invalidGzip(source){
  throw Error('Unexpected gzip asset during packaging at '+(source.name??'prerender.bin'))
}

function open(source){
  const fd=openSync(source.file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const stat=fstatSync(fd,{bigint:true})
    if(!stat.isFile()||Number(stat.size)!==source.size)throw Error(source.changed)
    const before=source.identity
    if(before&&(stat.dev!==before.dev||stat.ino!==before.ino||
      stat.mtimeNs!==before.mtimeNs||stat.ctimeNs!==before.ctimeNs))throw Error(source.changed)
    if(!before)source.identity={dev:stat.dev,ino:stat.ino,mtimeNs:stat.mtimeNs,ctimeNs:stat.ctimeNs}
    return fd
  }catch(error){
    closeSync(fd)
    throw error
  }
}

export function payload(items,capacity=inlineBytes){
  if(!Number.isSafeInteger(capacity)||capacity<64||capacity>inlineBytes)throw Error('Invalid packing window.')
  let length=0
  if(items.length<4||items.length>131072)throw Error('Standalone payload requires 4 to 131072 entries.')
  for(const item of items){
    if(!Number.isSafeInteger(item.length)||item.length<0)throw Error('Invalid standalone item length.')
    length+=5+item.length
    if(length>limit)throw Error('Standalone payload exceeds 1 GiB. Move large assets to external storage.')
    if(!Buffer.isBuffer(item)&&typeof item.text!=='string'){
      const {source,offset}=item
      if(!Number.isSafeInteger(source.size)||!Number.isSafeInteger(offset)||offset<0||offset+item.length>source.size)
        throw Error(source.changed)
    }
  }
  // The receiver consumes each block synchronously. A one-block payload
  // can be retained until signing finishes without opening its inputs twice.
  function each(consume){
    const bytes=Buffer.allocUnsafe(length<=capacity?length:Math.min(capacity,1024*1024))
    let used=0,position=0,current,fd
    function flush(){
      consume(bytes.subarray(0,used),position)
      position+=used
      used=0
    }
    function close(){
      if(fd===undefined)return
      const prior=fd
      fd=current=undefined
      closeSync(prior)
    }
    try{
      for(const item of items){
        const {source,gzip}=item
        // Check the bytes as they pass through the existing packing window.
        // A same-size edit cannot inherit another file's validator.
        const check=item.digest?createHash('sha256'):null
        if(source&&current!==source){
          close()
          fd=open(source)
          current=source
        }
        // Keep the length prefix and gzip header together. Normalize
        // only the OS byte of a plain gzip header in our private copy.
        if(gzip&&item.length<18)invalidGzip(source)
        if(bytes.length-used<(gzip?14:4))flush()
        used=bytes.writeUInt32LE(item.length,used)
        if(typeof item.text==='string'&&item.length<=bytes.length-used){
          const n=bytes.write(item.text,used,item.length)
          if(n!==item.length)throw Error('Invalid UTF-8 payload length.')
          used+=n
        }else if(typeof item.text==='string'){
          // Write the server source and notices straight into the output.
          // Keep a split UTF-8 code point intact across a block boundary.
          let chars=0,total=0
          while(chars<item.text.length){
            const {read,written}=encoder.encodeInto(item.text.slice(chars),bytes.subarray(used))
            used+=written
            total+=written
            chars+=read
            if(chars<item.text.length)flush()
          }
          if(total!==item.length)throw Error('Invalid UTF-8 payload length.')
        }else for(let at=0;at<item.length;){
          if(used===bytes.length)flush()
          const n=Math.min(item.length-at,bytes.length-used)
          if(source){
            for(let read=0;read<n;){
              const got=readSync(fd,bytes,used+read,n-read,item.offset+at+read)
              if(!got)throw Error(source.changed)
              read+=got
            }
            if(check)check.update(bytes.subarray(used,used+n))
            if(gzip&&at===0){
              if(bytes.readUInt32LE(used)!==0x00088b1f)invalidGzip(source)
              bytes[used+9]=255
            }
          }else item.copy(bytes,used,at,at+n)
          used+=n
          at+=n
        }
        if(used===bytes.length)flush()
        if(check&&check.digest('hex')!==item.digest)throw Error(source.changed)
        bytes[used++]=0
      }
      flush()
      if(position!==length)throw Error('Standalone payload changed during packaging.')
    }finally{close()}
  }
  return {length,count:items.length,each}
}
