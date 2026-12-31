// Install the private packages inside a disposable Linux container. The
// controller sends a narrow set of tracked files and hash-checked tarballs
// over stdin. No host mounts, registry credentials, npm config or network.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { digest, json, root, text } from '../support.mjs'

const {values:{target}}=parseArgs({options:{target:{type:'string'}}})
assert.ok(['linux-arm64','linux-x64'].includes(target),'Pass --target linux-arm64 or linux-x64')
process.chdir(root)
const arch=target.slice('linux-'.length)
const platform=arch==='arm64'?'linux/arm64':'linux/amd64'
const image=text('tools/npm/template/Dockerfile.vercel').match(/^FROM (\S+) AS base$/m)[1]
const node=image.match(/^node:(\d+\.\d+\.\d+)-bookworm-slim@sha256:[a-f0-9]{64}$/)[1]
const pack='.work/npm-release'
const receipt=join(pack,'receipt.json')
const sha=process.env.RECEIPT_DIGEST??digest(receipt)
execFileSync(process.execPath,['.github/scripts/release-receipt.mjs','verify'],{
  env:{PATH:process.env.PATH,RECEIPT_DIGEST:sha},stdio:'inherit'
})
const manifest=join(pack,'manifest.json'),release=json(manifest)
const paths=[
  'README.md','package.json','package-lock.json','packages','tests','examples/shop','examples/shop-actions','examples/shelf',
  'examples/docs/public/start.md','examples/docs/public/favicon.ico','examples/docs/package-lock.json',
  'standalone/tests/service.mjs','standalone/vessel/shared.mjs','native/blood.version','native/toolchain.mjs',
  'native/listener-inputs.mjs','native/backlog-check.mjs','native/prebuilt/manifest.json','native/notices',
  'tools/npm/template','tools/npm/app-agents.md','tools/npm/stage-native.mjs','tools/npm/framework.md',
  'tools/npm/typescript','tools/npm/compression','Dockerfile','LICENSE','bench/fixture.mjs','bench/shared/poster.svg',
  'bench/http.mjs','bench/system.mjs'
]
const tracked=execFileSync('git',['ls-files','-z','--',...paths],{encoding:'utf8'}).split('\0').filter(Boolean)
const files=new Set([...tracked,manifest,receipt])
for(const archive of [release.framework,release.generator,...Object.values(release.runtimes)]){
  assert.match(archive.filename,/^[a-z0-9.-]+\.tgz$/)
  files.add(join(pack,archive.filename))
}

// Do not copy npm's cache index. Only send package bytes that match a
// lockfile entry for this target, including optional Linux packages.
const missing=new Set()
for(const dir of ['.','tools/npm/typescript','tools/npm/compression']){
  const lock=json(join(dir,'package-lock.json'))
  for(const pkg of Object.values(lock.packages)){
    if(!pkg.integrity||(pkg.cpu&&!pkg.cpu.includes(arch))||(pkg.os&&!pkg.os.includes('linux')))continue
    assert.match(pkg.resolved,/^https:\/\/registry\.npmjs\.org\//)
    assert.match(pkg.integrity,/^sha512-/)
    const hex=Buffer.from(pkg.integrity.slice(7),'base64').toString('hex')
    const filename=join('.work/npm/_cacache/content-v2/sha512',hex.slice(0,2),hex.slice(2,4),hex.slice(4))
    if(!existsSync(filename)){missing.add(pkg.resolved);continue}
    assert.equal('sha512-'+createHash('sha512').update(readFileSync(filename)).digest('base64'),pkg.integrity)
    files.add(filename)
  }
}
assert.equal(missing.size,0,'Prime the Linux package cache first\n'+[...missing].join('\n'))
for(const file of files){
  assert.doesNotMatch(file,/^[-/]|(?:^|\/)\.\.(?:\/|$)|(?:^|\/)\.(?:npmrc|env(?:\.|$))|\.(?:pem|key|sqlite|log)$/)
  assert.ok(lstatSync(file).isFile(),file)
}
const input=execFileSync('tar',['-cf','-',...files],{
  maxBuffer:256<<20,env:{PATH:process.env.PATH,COPYFILE_DISABLE:'1'}
})
const tests=[
  'npm-install.mjs','server-limits.mjs','shutdown.mjs --packed','native-supervisor.mjs --packed',
  'prerender.mjs --packed','prerender-archive.mjs --packed','uploads.mjs','stream-pages.mjs',
  'forms.mjs --packed','shop-actions.mjs --packed','standalone-routing.mjs','standalone-compat.mjs',
  'standalone-admission.mjs','standalone-verify.mjs','standalone-delivery.mjs'
]
const script=[
  'mkdir /tmp/home /tmp/repo','cd /tmp/repo','tar --warning=no-unknown-keyword -xf -',
  'export HOME=/tmp/home CI=true npm_config_offline=true npm_config_cache=/tmp/repo/.work/npm',
  'export npm_config_fund=false npm_config_audit=false npm_config_update_notifier=false',
  'node -v','npm -v','uname -m','getconf GNU_LIBC_VERSION',
  'test "$(node -p process.arch)" = '+arch,'test "$(node -v)" = v'+node,
  'npm ci --ignore-scripts --include=dev --include=optional','npm run prime:npm',
  'test -s node_modules/@esbuild/linux-'+arch+'/bin/esbuild',
  'test -s node_modules/lightningcss-linux-'+arch+'-gnu/package.json',
  'test -s tools/npm/typescript/node_modules/@typescript/typescript-linux-'+arch+'/package.json',
  ...tests.flatMap(name=>['echo Checking '+name,'node tests/'+name])
].join('\n')
console.log('Checking',target,image,'receipt',sha,'inputs',files.size)
execFileSync('docker',['run','--platform',platform,'--pull=never','--network=none','--rm',
  '--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--user=65532:65532',
  '--tmpfs=/tmp:rw,exec,mode=1777,size=1200m','-i',image,'sh','-ec',script],
  {input,stdio:['pipe','inherit','inherit']})
console.log('Verified',tests.length,'offline checks on',target,'without native certification')
