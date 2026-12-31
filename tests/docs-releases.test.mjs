import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { packageReceipt, pinSite, publicVersions } from '../tools/docs-releases.mjs'
import { releaseNotes } from '../examples/docs/lib/release-notes.ts'

const read = path => JSON.parse(readFileSync(new URL('../examples/docs/' + path, import.meta.url)))
const releases = read('lib/npm-releases.json')
const [current, prior] = releases
const latest = current.framework.version
const earlier = prior.framework.version

// Construct a registry response from the public receipts. No network or npm credentials.
function registry(field) {
  const name = current[field].name
  const versions = {}, time = {}
  for (const row of releases) {
    const { version, published, integrity, url } = row[field]
    time[version] = published
    versions[version] = { name, version, gitHead: row.commit, dist: { integrity, tarball: url } }
  }
  return { name, versions, time, 'dist-tags': { latest } }
}

test('every published pair has notes and the site uses its most recent SDK', () => {
  const sdk = registry('framework'), cli = registry('generator')
  assert.deepEqual(publicVersions(sdk, cli), releases.map(r => r.framework.version))
  assert.ok(releases.some(r => r.framework.version === '0.2.0-alpha.22'))
  assert.equal(read('package.json').dependencies[sdk.name], latest)
  const lock = read('package-lock.json').packages
  assert.equal(lock[''].dependencies[sdk.name], latest)
  const pin = lock['node_modules/' + sdk.name]
  assert.equal(pin.version, latest)
  assert.equal(pin.integrity, current.framework.integrity)
  assert.equal(pin.resolved, current.framework.url)
})

test('copyable release commands use the project CLI in a fresh shell', () => {
  for (const { framework } of releases) {
    const { notes } = releaseNotes[framework.version]
    for (const line of notes) assert.doesNotMatch(line, /\brun\s+`vessel\s/i, framework.version)
  }
})

test('new versions need human notes and two complete publications from the same source', () => {
  const next = latest.replace(/\d+$/, n => String(Number(n) + 1))
  const sdk = registry('framework'), cli = registry('generator')
  sdk['dist-tags'].latest = next
  sdk.versions[next] = { gitHead: 'a'.repeat(40) }
  assert.throws(() => publicVersions(sdk, cli), /finish publishing/)
  cli['dist-tags'].latest = next
  assert.throws(() => publicVersions(sdk, cli), /published versions differ/)
  cli.versions[next] = { gitHead: 'b'.repeat(40) }
  assert.throws(() => publicVersions(sdk, cli), /Add notes for/)
  const notes = { ...releaseNotes, [next]: { title: 'Example', notes: [' '] } }
  assert.throws(() => publicVersions(sdk, cli, notes), /Empty release notes/)
  notes[next].notes = ['A user-visible change.']
  sdk.time[next] = cli.time[next] = '2099-01-01T00:00:00.000Z'
  assert.throws(() => publicVersions(sdk, cli, notes), /Source commits differ/)
  cli.versions[next].gitHead = sdk.versions[next].gitHead
  assert.equal(publicVersions(sdk, cli, notes)[0], next)
  cli.time[next] = cli.time[earlier]
  assert.throws(() => publicVersions(sdk, cli, notes), /publication order/)
})

test('unreleased stage builds and draft notes never produce a public changelog entry', () => {
  const sdk = registry('framework')
  sdk.versions['0.0.0-stage'] = {}
  sdk.versions['0.2.0-alpha.9999'] = {}
  const notes = { ...releaseNotes, '0.2.0-alpha.9999': { title: 'Draft', notes: ['Draft'] } }
  assert.equal(publicVersions(sdk, registry('generator'), notes).length, releases.length)
  delete sdk.versions[earlier]
  assert.throws(() => publicVersions(sdk, registry('generator')), /versions differ/)
})

test('measure the actual archive and reject different bytes, dates or URLs', () => {
  const sdk = registry('framework'), item = sdk.versions[latest]
  const bytes = Buffer.from('compressed tarball')
  item.dist.integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
  assert.deepEqual(packageReceipt(sdk, latest, bytes), { ...current.framework, integrity: item.dist.integrity, size: bytes.length })
  assert.throws(() => packageReceipt(sdk, latest, Buffer.from('bad')), /integrity mismatch/)
  item.dist.tarball = 'https://example.com/other.tgz'
  assert.throws(() => packageReceipt(sdk, latest, bytes))
  sdk.time[latest] = 'unknown'
  assert.throws(() => publicVersions(sdk, registry('generator')), /publication order/)
})

test('pin only the SDK, preserving all other lock entries and rejecting a changed dependency tree', () => {
  const sdk = registry('framework'), pkg = read('package.json'), lock = read('package-lock.json')
  const pin = lock.packages['node_modules/vessel-react']
  const original = structuredClone({ pkg, lock })
  Object.assign(sdk.versions[latest], structuredClone(pin))
  pkg.dependencies[sdk.name] = lock.packages[''].dependencies[sdk.name] = pin.version = earlier
  pin.resolved = prior.framework.url
  pin.integrity = prior.framework.integrity
  const before = structuredClone({ pkg, lock })
  sdk.versions[latest].dependencies = { changed: '1.0.0' }
  assert.throws(() => pinSite(pkg, lock, sdk, current.framework), /changed dependencies/)
  assert.deepEqual({ pkg, lock }, before)
  sdk.versions[latest].dependencies = pin.dependencies
  pinSite(pkg, lock, sdk, current.framework)
  assert.deepEqual({ pkg, lock }, original)
})
