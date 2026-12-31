// Refresh the public changelog from npm. No npm client, credentials or publish step.
// Add release notes first. Keep the generator and SDK on the same public release.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { releaseNotes } from '../examples/docs/lib/release-notes.ts'

const docs = resolve(import.meta.dirname, '../examples/docs')
const registry = 'https://registry.npmjs.org/'
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const digest = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64')
const edition = version => {
  assert.match(version, /^0\.2\.0-alpha\.[1-9]\d*$/, 'Review the release series before changing channels')
  return Number(version.split('.').at(-1))
}

export function publicVersions(sdk, generator, notes = releaseNotes) {
  const latest = sdk['dist-tags'].latest
  assert.equal(latest, generator['dist-tags'].latest, 'Wait for the SDK and generator to finish publishing')
  const end = edition(latest)
  // Earlier receipts are archived separately. Never invent a release for an unused number.
  const versions = data => Object.keys(data.versions).filter(v => /^0\.2\.0-alpha\.[1-9]\d*$/.test(v) &&
    edition(v) >= 22 && edition(v) <= end).sort((a,b) => edition(b) - edition(a))
  const releases = versions(sdk)
  assert.deepEqual(releases, versions(generator), 'The published versions differ')
  assert.equal(releases[0], latest, 'Missing the current release')
  const missing = releases.filter(v => !Object.hasOwn(notes, v))
  assert.equal(missing.length, 0, 'Add notes for ' + missing.join(', ') +
    ' in examples/docs/lib/release-notes.ts, then run node tools/docs-releases.mjs --write')
  let last = Infinity, lastGenerator = Infinity
  for (const version of releases) {
    const { title, notes: paragraphs } = notes[version]
    assert.ok(title.trim() && paragraphs.length && paragraphs.every(line => line.trim()), 'Empty release notes for ' + version)
    const time = Date.parse(sdk.time[version])
    assert.ok(time > 0 && time < last, 'Unexpected publication order for ' + version)
    last = time
    const created = Date.parse(generator.time[version])
    assert.ok(created > 0 && created < lastGenerator, 'Unexpected generator publication order for ' + version)
    lastGenerator = created
    const commit = sdk.versions[version].gitHead
    assert.match(commit, /^[a-f0-9]{40}$/)
    assert.equal(generator.versions[version].gitHead, commit, 'Source commits differ for ' + version)
  }
  return releases
}

async function download(name, from) {
  if (from) return readFileSync(join(from, name))
  const response = await fetch(registry + name, { redirect: 'error', signal: AbortSignal.timeout(30000) })
  assert.ok(response.ok, name + ' returned HTTP ' + response.status)
  return Buffer.from(await response.arrayBuffer())
}

function receipt(data, version, size) {
  const item = data.versions[version], name = data.name
  assert.equal(item.name, name)
  assert.equal(item.version, version)
  const published = data.time[version]
  assert.ok(Date.parse(published) > 0, 'Missing publication time for ' + name + '@' + version)
  const filename = name + '-' + version + '.tgz'
  const url = registry + name + '/-/' + filename
  assert.equal(item.dist.tarball, url)
  assert.match(item.dist.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/)
  assert.ok(Number.isSafeInteger(size) && size > 0, 'Run node tools/docs-releases.mjs --write for ' + version)
  return { name, version, integrity: item.dist.integrity, filename, size, published, url }
}

export function packageReceipt(data, version, bytes) {
  const item = receipt(data, version, bytes.length)
  assert.equal(digest(bytes), item.integrity, 'Archive integrity mismatch for ' + item.filename)
  return item
}

export function pinSite(pkg, lock, data, receipt) {
  const key = 'vessel-react', pin = lock.packages['node_modules/' + key]
  assert.equal(pkg.dependencies[key], pin.version, 'Resolve the existing docs lockfile first')
  assert.equal(lock.packages[''].dependencies[key], pin.version)
  const item = data.versions[receipt.version]
  for (const field of ['license','dependencies','optionalDependencies','peerDependencies','peerDependenciesMeta','bin','engines','os','cpu','hasInstallScript']) {
    assert.deepEqual(item[field], pin[field], 'The SDK changed ' + field + '. Review and regenerate the docs lockfile with npm.')
  }
  pkg.dependencies[key] = lock.packages[''].dependencies[key] = receipt.version
  Object.assign(pin, { version: receipt.version, resolved: receipt.url, integrity: receipt.integrity })
}

async function refresh({ write, from }) {
  const metadata = async name => {
    const data = JSON.parse(await download(from ? name + '.json' : name, from))
    assert.equal(data.name, name)
    return data
  }
  const [sdk, generator] = await Promise.all(['vessel-react','create-vessel-app'].map(metadata))
  const versions = publicVersions(sdk, generator)
  const file = join(docs, 'lib/npm-releases.json')
  const previous = read(file)
  const saved = new Map(previous.map(row => [row.framework.version, row]))
  for (const version of saved.keys()) assert.ok(versions.includes(version), 'Refusing to drop published version ' + version)
  async function archive(data, version, prior) {
    // Ordinary PR checks read two public manifests. Rewriting or checking offline verifies every tarball.
    if (!write && !from) return receipt(data, version, prior?.size)
    const filename = data.name + '-' + version + '.tgz'
    return packageReceipt(data, version, await download(from ? filename : data.name + '/-/' + filename, from))
  }
  const rows = []
  for (const version of versions) {
    const prior = saved.get(version)
    const [framework, installer] = await Promise.all([
      archive(sdk, version, prior?.framework), archive(generator, version, prior?.generator)
    ])
    const row = { commit: sdk.versions[version].gitHead, framework, generator: installer }
    if (prior) assert.deepEqual(row, prior, 'Published package changed for ' + version + '. Review the archives.')
    rows.push(row)
  }
  const manifest = join(docs,'package.json'), lockfile = join(docs,'package-lock.json')
  const pkg = read(manifest), lock = read(lockfile)
  pinSite(pkg, lock, sdk, rows[0].framework)
  function sync(path, text) {
    if (readFileSync(path, 'utf8') === text) return
    assert.ok(write, 'Stale ' + path + '. Run node tools/docs-releases.mjs --write')
    writeFileSync(path, text)
  }
  for (const [path, data] of [[file, rows], [manifest, pkg], [lockfile, lock]]) {
    sync(path, JSON.stringify(data, null, 2) + '\n')
  }
  // Read the new receipts only after writing them. Leave historical performance data alone.
  const { benchmarkReport } = await import('../examples/docs/lib/benchmarks.server.ts')
  const { benchmarkMarkdown } = await import('./docs-markdown.mjs')
  sync(join(docs, 'public/benchmarks.md'), benchmarkMarkdown(benchmarkReport()))
  console.log((write ? 'Updated' : 'Verified') + ' Vessel changelog through ' + versions[0])
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { write:{ type:'boolean' }, from:{ type:'string' } } })
  await refresh(values)
}
