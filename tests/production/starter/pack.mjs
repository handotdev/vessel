// Build a private, reproducible kit using only artifacts from the pinned
// installer and content hashes in its public package lock. No cache index.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {constants,copyFileSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {previewArchive} from '../../../tools/npm/preview.mjs'
import {json,digest} from '../../support.mjs'
const {values:{checkout,output,fingerprint}}=parseArgs({options:{
  checkout:{type:'string'},output:{type:'string'},fingerprint:{type:'string'}
}})
assert.ok(checkout&&output&&fingerprint,
  'Use --checkout <prepared checkout> --output <new directory> --fingerprint <release receipt SHA-256>')
const destination=resolve(output),root=resolve(checkout)
const dir=join(root,'.work/npm-release')
const release=json(join(dir,'receipt.json'))
assert.equal(digest(join(dir,'receipt.json')),fingerprint,'The release receipt changed')
assert.deepEqual(release.release,json(join(dir,'manifest.json')))
assert.equal(release.manifestSHA256,digest(join(dir,'manifest.json')))
assert.equal(release.commit,execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim())
const {archive,framework}=previewArchive('compact',dir)
const lock=JSON.parse(execFileSync('tar',['-xOzf','-','package/runtime/starter-lock.json'],{input:archive}))
const integrity=b=>'sha512-'+createHash('sha512').update(b).digest('base64')
assert.equal(framework.integrity,release.release.framework.integrity)
const pin=lock.packages['node_modules/vessel-react']
assert.equal(pin.resolved,'file:vendor/vessel-react.tgz')
assert.equal(pin.integrity,framework.integrity)
const {version,runtimes}=release.release
const files=new Map()
const inputs={commit:release.commit,version,runtimes,sdk:framework.integrity,
  installer:integrity(archive),platforms:{}}
for(const [target,runtime] of Object.entries(runtimes)){
  assert.match(target,/^(darwin-arm64|linux-(arm64|x64))$/)
  assert.equal(runtime.version,release.native.version)
  assert.equal(runtime.hostSha256,release.native.hosts[target].sha256)
  const [os,cpu]=target.split('-')
  const selected=[]
  for(const [name,item] of Object.entries(lock.packages)){
    if(!name||name==='node_modules/vessel-react'||(item.os&&!item.os.includes(os))||(item.cpu&&!item.cpu.includes(cpu)))continue
    assert.match(item.resolved,/^https:\/\/registry\.npmjs\.org\//)
    assert.match(item.integrity,/^sha512-/)
    const hex=Buffer.from(item.integrity.slice(7),'base64').toString('hex')
    assert.equal(hex.length,128)
    const file=join(root,'.work/npm/_cacache/content-v2/sha512',hex.slice(0,2),hex.slice(2,4),hex.slice(4))
    assert.equal(integrity(readFileSync(file)),item.integrity,name)
    files.set('packages/'+Buffer.from(hex,'hex').toString('base64url')+'.tgz',file)
    selected.push(hex)
  }
  inputs.platforms[target]=[...new Set(selected)].sort()
  assert.match(runtime.filename,/^vessel-react-runtime-[a-z0-9.-]+\.tgz$/)
  const runtimeFile=join(dir,runtime.filename)
  assert.equal(integrity(readFileSync(runtimeFile)),runtime.integrity)
  files.set(runtime.filename,runtimeFile)
}
assert.ok(!existsSync(destination),'Use a new private directory')
mkdirSync(destination,{mode:0o700})
mkdirSync(join(destination,'packages'))
for(const [name,source] of files)copyFileSync(source,join(destination,name),constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE)
writeFileSync(join(destination,'installer.tgz'),archive,{flag:'wx'})
writeFileSync(join(destination,'inputs.json'),JSON.stringify(inputs,null,2)+'\n',{flag:'wx'})
const meta=digest(join(destination,'inputs.json'))
const script=readFileSync(join(import.meta.dirname,'create.mjs'),'utf8')
assert.equal(script.split('REPLACE_WITH_LOCK_DIGEST').length,2)
writeFileSync(join(destination,'create.mjs'),script.replace('REPLACE_WITH_LOCK_DIGEST',meta),{flag:'wx'})
const guide=readFileSync(join(import.meta.dirname,'GUIDE.md'),'utf8')
  .replace('{sdk}',version).replace('{revision}',release.commit.slice(0,7))
  .replace('{runtime}',release.native.version).replace('{blood}',release.native.hosts['darwin-arm64'].blood)
writeFileSync(join(destination,'README.md'),guide,{flag:'wx'})
console.log('Offline release',inputs.commit,version,'lock',meta,'create.mjs',digest(join(destination,'create.mjs')))
console.log('Reused',files.size-Object.keys(runtimes).length,'integrity-pinned archives for',Object.keys(inputs.platforms))
