// Build portable checks from the measured SDK, without a registry or a
// container. Keep the app, metadata and driver together on each machine.
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { command, digest, json, root } from '../../../tests/support.mjs'
import { testSDK } from '../../../tests/test-sdk.mjs'
import { deliveryRoutes } from '../../../tests/delivery-routes.mjs'
import { createDemo } from '../../../examples/delivery/create.mjs'

const [label,...args]=process.argv.slice(2)
const live=args.includes('--no-prerender')
const selection=args.filter(arg=>arg!=='--no-prerender')
assert.match(label ?? '',/^[a-z0-9-]+$/,'Choose an unused label for the output directory.')
const stage=join(root,'.work/npm-release')
const manifest=json(join(stage,'manifest.json'))
const targets=selection.length ? selection : Object.keys(manifest.runtimes)
for (const target of targets) assert(Object.hasOwn(manifest.runtimes,target),'Unknown target.')
const out=join(root,'.work','demo-'+label)
mkdirSync(out)
for (const target of targets) {
  const temp=mkdtempSync(join(root,'.work/make-demo-'))
  try {
    const env={...process.env,VESSEL_RUNTIME_CACHE:join(temp,'cache'),npm_config_offline:'true'}
    const app=join(temp,'listening-shelf')
    createDemo(app,'vessel-react')
    const bin=testSDK(app,{target})
    command(app,['build','--standalone','--target',target,'--offline',...(live?['--no-prerender']:[])],env,bin)
    const build=join(app,'.vessel/build')
    const graph=json(join(build,'manifest.json'))
    const report=json(join(build,'standalone.json'))
    assert.equal(report.version,manifest.version)
    assert.equal(report.target,target)
    const exe=join(app,'dist/listening-shelf')
    assert.equal(report.sha256,digest(exe))
    const routes=deliveryRoutes(app,bin,graph,env)
    const dir=join(out,target)
    mkdirSync(dir)
    const shipped=join(dir,'listening-shelf')
    renameSync(exe,shipped)
    const verified=JSON.parse(command(app,['verify',shipped,'--target',target,'--json'],env,bin))
    assert.equal(verified.verified,true)
    assert.equal(verified.sha256,report.sha256)
    assert.equal(verified.hostSha256,manifest.runtimes[target].hostSha256)
    assert.equal(verified.prerenderDisabled,live)
    assert.equal(verified.prerendered,live?0:1)
    copyFileSync(join(import.meta.dirname,'delivery-check.mjs'),join(dir,'check.mjs'))
    if (target==='darwin-arm64') copyFileSync(join(root,'examples/delivery/Start.command'),join(dir,'Start.command'))
    const result={target,verified,version:report.version,sha256:report.sha256,sdk:manifest.framework.integrity,
      runtime:manifest.runtimes[target].integrity,routes}
    writeFileSync(join(dir,'expected.json'),JSON.stringify(result,null,2)+'\n')
    console.log(target,report.sha256,Object.values(routes).map(r=>r.mode+' '+r.bytes+' B').join(', '))
  } finally {rmSync(temp,{recursive:true,force:true})}
}
