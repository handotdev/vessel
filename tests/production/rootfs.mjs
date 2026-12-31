// The controller builds the app elsewhere. Only its executable and the
// exact shared objects in the native receipt reach the app container.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { digest, json, root, text } from '../support.mjs'

export const image=text(join(root,'tools/npm/template/Dockerfile.vercel')).match(/^FROM (\S+) AS base$/m)[1]
export const docker=(args,input,encoding='utf8')=>execFileSync('docker',args,{
  input,encoding,maxBuffer:96<<20,stdio:['pipe','pipe','inherit'],timeout:120000
})
export const hosts=json(join(root,'native/prebuilt/manifest.json')).hosts

export function rootfs(target,exe,sha256){
  assert.ok(['linux-arm64','linux-x64'].includes(target))
  assert.equal(digest(exe),sha256)
  const arm=target==='linux-arm64'
  const platform=arm?'linux/arm64':'linux/amd64'
  const lib='lib/'+(arm?'aarch64':'x86_64')+'-linux-gnu'
  const loader=arm?'lib/ld-linux-aarch64.so.1':'lib64/ld-linux-x86-64.so.2'
  const inputs=['libm.so.6','libz.so.1','libstdc++.so.6','libgcc_s.so.1','libc.so.6']
  assert.deepEqual([...hosts[target].shared].sort(),[...inputs,loader.split('/')[1]].sort())
  const files=[loader,...inputs.map(name=>lib+'/'+name)]
  const flags=['--pull=never','--platform',platform,'--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--user=65532:65532']
  const assemble=[
    'cat > shop','chmod 755 shop',
    'echo "'+sha256+'  shop" | sha256sum -c - >&2',
    'mkdir -p '+lib+' lib64',
    ...files.map(path=>'cp -L /'+path+' '+path),
    'tar -cf - shop '+files.join(' ')
  ].join('\n')
  const tar=docker(['run','--rm','--network=none',...flags,'--tmpfs=/tmp:rw,mode=1777,size=128m',
    '--workdir=/tmp','-i',image,'sh','-ec',assemble],readFileSync(exe),null)
  const actual=execFileSync('tar',['-tf','-'],{input:tar,encoding:'utf8'}).trim().split('\n')
  assert.deepEqual(actual,['shop',...files])
  // Give this private, untagged image a unique identity for cleanup.
  const imported=docker(['image','import','--platform',platform,'--change','LABEL vessel.rehearsal='+randomUUID(),'-'],tar).trim()
  assert.match(imported,/^sha256:[a-f0-9]{64}$/)
  return {imported,flags,close(){docker(['image','rm','--no-prune',imported])}}
}
