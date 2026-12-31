// Prepare a handoff from four locally produced kits. Keep both npm
// receipts here. The other machine gets just the apps and their tests.
import assert from 'node:assert/strict'
import {constants,copyFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {parseArgs} from 'node:util'
import {archiveName,fileHash,inspect,plans} from './run-x64.mjs'

export function bind(rows,previous,current){
  for(const {record} of rows){
    assert.equal(record.version,current.commit,'Kit and candidate revisions differ')
    for(const [name,build] of Object.entries(record.builds)){
      const {release,native}=name==='previous'?previous:current
      assert.equal(build.sdk,release.framework.integrity)
      assert.equal(build.version,release.version)
      assert.deepEqual(build.runtime,release.runtimes['linux-x64'])
      assert.equal(build.listener,native.listeners['linux-x64'])
      assert.equal(build.host,native.hosts['linux-x64'].sha256)
    }
  }
}
export function bundle({kits,output,previous,current}){
  const items=plans.map(archiveName)
  const sums=items.map(name=>{
    const file=join(kits,name)
    const line=fileHash(file)+'  '+name+'\n'
    assert.equal(readFileSync(file+'.sha256','utf8'),line,'Bad kit checksum '+name)
    return line
  })
  mkdirSync(output,{mode:0o700})
  const copy=(from,file)=>copyFileSync(join(from,file),join(output,file),constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE)
  for(const item of items)copy(kits,item)
  copy(import.meta.dirname,'run-x64.mjs')
  copyFileSync(join(import.meta.dirname,'X64.md'),join(output,'README.md'),constants.COPYFILE_EXCL)
  const file=join(output,'SHA256SUMS')
  writeFileSync(file,fileHash(join(output,'run-x64.mjs'))+'  run-x64.mjs\n'+sums.join(''),{flag:'wx'})
  bind(inspect(output),previous,current)
  return fileHash(file)
}
if(import.meta.main){
  const {values:{kits,output,previous,current}}=parseArgs({options:{
    kits:{type:'string'},output:{type:'string'},previous:{type:'string'},current:{type:'string'}
  }})
  assert.ok(kits&&output&&previous&&current,'Use --kits <archives> --output <new directory> --previous <receipt> --current <receipt>')
  const read=path=>JSON.parse(readFileSync(path,'utf8'))
  const fingerprint=bundle({kits,output,previous:read(previous),current:read(current)})
  console.log('Verified four private kits. Keep this SHA256SUMS fingerprint separately.',fingerprint)
}
