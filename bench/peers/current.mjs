// Validate a current package separately from the original alpha.19 replay.
// The caller pins the build receipt. The site lock pins the public control.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {lstatSync,readdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'

const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const sha256=/^[0-9a-f]{64}$/
const integrity=/^sha512-[A-Za-z0-9+/]{86}==$/
const version=/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?$/

// Include source, locks, tooling and every staged archive. The receipt
// itself is hashed separately. Never follow a link out of the input tree.
export function stagedTree(dir) {
  const ledger=createHash('sha256')
  function scan(relative) {
    for(const name of readdirSync(join(dir,relative)).sort()){
      const item=join(relative,name)
      if(item==='peers.json') continue
      const path=join(dir,item)
      const info=lstatSync(path)
      if(info.isDirectory())scan(item)
      else {
        assert(info.isFile(),'Expected an ordinary staged file')
        ledger.update(JSON.stringify([item,hash(readFileSync(path))])+'\n')
      }
    }
  }
  scan('')
  return ledger.digest('hex')
}

export function currentPackages(dir,digest,control) {
  const bytes=readFileSync(join(dir,'receipt.json'))
  assert.match(digest,sha256)
  assert.equal(hash(bytes),digest,'Candidate receipt does not match the expected digest')
  const receipt=JSON.parse(bytes)
  const manifest=readFileSync(join(dir,'manifest.json'))
  assert.equal(receipt.manifestSHA256,hash(manifest))
  const release=JSON.parse(manifest)
  assert.deepEqual(release,receipt.release)
  assert.match(receipt.commit,/^[0-9a-f]{40}$/)
  const {framework,runtimes}=release
  const runtime=runtimes['linux-arm64']
  assert.equal(framework.name,'vessel-react')
  assert.equal(framework.version,release.version)
  assert.equal(runtime.name,'vessel-react-runtime-linux-arm64')
  assert.equal(runtime.version,receipt.native.version)
  for (const entry of [framework,runtime]) {
    assert.match(entry.version,version)
    assert.equal(entry.filename,entry.name+'-'+entry.version+'.tgz')
    assert.match(entry.integrity,integrity)
  }
  assert.match(control.version,version)
  assert.match(control.integrity,integrity)
  assert.equal(control.resolved,'https://registry.npmjs.org/vessel-react/-/vessel-react-'+control.version+'.tgz')
  assert.notEqual(control.integrity,framework.integrity,'Expected two different SDKs')
  const listener=receipt.native.listeners['linux-arm64']
  assert.match(listener,sha256)
  assert.match(runtime.hostSha256,sha256)
  assert.equal(runtime.hostSha256,receipt.native.hosts['linux-arm64'].sha256)
  return {
    archives:{reference:control.integrity,vessel:framework.integrity,runtime:runtime.integrity},
    current:{receipt:digest,manifest:receipt.manifestSHA256,commit:receipt.commit,
      control:control.version,version:framework.version,runtimeFile:runtime.filename,
      hostSHA256:runtime.hostSha256,listeners:{vessel:listener}}
  }
}
