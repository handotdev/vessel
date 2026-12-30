import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { json, root } from './support.mjs'

// The website lock pins both the package version and integrity. Always use
// the same validation as the candidate before extracting a rollback SDK.
function websitePackage(archive) {
  const {version,integrity} = json(join(root,'examples/docs/package-lock.json')).packages['node_modules/vessel-react']
  const framework = {filename:basename(archive),integrity}
  const sdkDir = dirname(archive)
  return {version,framework,sdkDir}
}

function readPins(sdkDir,framework,target) {
  assert.ok(['linux-x64','linux-arm64','darwin-arm64'].includes(target),'Unknown runtime target')
  const pins=JSON.parse(execFileSync('tar',['-xOzf','-','package/bin/runtimes.json'],
    {input:checked(sdkDir,framework),encoding:'utf8'}))
  const item=pins[target]
  assert.equal(item.name,'vessel-react-runtime-'+target)
  assert.match(item.version,/^\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/)
  assert.equal(item.filename,item.name+'-'+item.version+'.tgz')
  assert.match(item.integrity,/^sha512-[a-zA-Z0-9+/]{86}==$/)
  return pins
}

// The release workflow needs the previous filename before it has the
// previous host. Derive it only from a verified SDK, never a guessed tag.
export function websiteRuntimeName(archive,target) {
  const {sdkDir,framework}=websitePackage(archive)
  return readPins(sdkDir,framework,target)[target].filename
}

export function websiteSDK(archive, {runtimeTarget} = {}) {
  const {version,framework,sdkDir}=websitePackage(archive)
  const stage = join(root,'.work/npm-release')
  // A rollback executable must use the host pinned by its own SDK. Keep
  // both archives together when the candidate changes the runtime pin.
  let runtimes, runtimeDir
  if (runtimeTarget) {
    runtimes = readPins(sdkDir,framework,runtimeTarget)
    const item = runtimes[runtimeTarget]
    runtimeDir = existsSync(join(sdkDir,item.filename)) ? sdkDir : stage
    assert.ok(existsSync(join(runtimeDir,item.filename)),'Place '+item.filename+' alongside '+archive)
  } else runtimes = json(join(stage,'manifest.json')).runtimes
  console.log('Starting the rollout from the locked website package',version)
  return {sdkDir,runtimeDir,manifest:{version,runtimes,framework}}
}

export function checked(dir,item) {
  assert.match(item.filename,/^[a-z0-9.-]+\.tgz$/)
  const bytes = readFileSync(join(dir,item.filename))
  assert.equal('sha512-'+createHash('sha512').update(bytes).digest('base64'),item.integrity)
  return bytes
}

// Exercise the checked tarball inside the repository, borrowing the same
// exact React and TypeScript versions across compiler variants. npm-install
// separately tests the published installation flow with a loopback registry.
export function testSDK(app, {stage=join(root,'.work/npm-release'),target=process.platform+'-'+process.arch,
  manifest=json(join(stage,'manifest.json')), sdkDir=stage, runtimeDir=stage, vendor=true}={}) {
  const dest = join(app,'node_modules/vessel-react')
  mkdirSync(dest,{recursive:true})
  execFileSync('tar',['-xzf','-','--strip-components','1','-C',dest],{input:checked(sdkDir,manifest.framework)})
  assert.equal(json(join(dest,'package.json')).version,manifest.version)
  if (manifest.runtimes) {
    const item = manifest.runtimes[target]
    const bytes = checked(runtimeDir,item)
    if (vendor) {
      mkdirSync(join(app,'vendor'))
      writeFileSync(join(app,'vendor',item.filename),bytes)
    }
  } else {
    // The pinned upstream comparison SDK already contains the three hosts.
    assert.match(manifest.revision,/^[a-f0-9]{40}$/)
    const folder = join(dest,'bin/standalone',target)
    const inventory = json(join(root,'standalone/production/packages/manifest.json')).hosts[target]
    assert.deepEqual(json(join(folder,'host.json')),inventory)
    assert.equal(createHash('sha256').update(readFileSync(join(folder,'vessel'))).digest('hex'),inventory.sha256)
  }
  for (const name of ['react','react-dom','scheduler'])
    cpSync(join(root,'node_modules',name),join(app,'node_modules',name),{recursive:true})
  writeFileSync(join(app,'package.json'),JSON.stringify({name:basename(app),private:true,type:'module'}))
  return join(dest,'bin/vessel.mjs')
}
