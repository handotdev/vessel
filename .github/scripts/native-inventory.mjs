// The npm lock cannot describe the prebuilt Blood listeners and linked V8 hosts.
// OSV accepts public Git revisions and exact upstream tags alongside crates.io
// versions. Only those public identifiers leave the runner. No repository data,
// customer paths, private file digests or binaries are sent to the service.
// https://google.github.io/osv.dev/post-v1-querybatch/
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { nativeInventory } from '../../tools/npm/stage-native.mjs'
import { readListeners } from '../../native/listener-inputs.mjs'
import { current, digest, evidence, json, label, replay, root, targets } from '../../standalone/vessel/shared.mjs'

const sqlite = 'https://github.com/sqlite/sqlite'
const bloodRepo = 'https://github.com/anomalyco/blood'
const production = join(root, 'standalone/production')

// Continue querying the full upstream tag. The three V8 builds apply
// https://github.com/sqlite/sqlite/commit/7d7f091ddeed8278646a999fd3c3e97cd189031a
// https://github.com/sqlite/sqlite/commit/318e80e8f8a1c16476597e17ad268405f91e638c
// https://github.com/sqlite/sqlite/commit/d2708a67f8a10270ad563b2f21933a4caf580bcb
// in standalone/lab/hosts/sqlite.sh and record the patched amalgamation hash.
// The packed tests also verify JSON, disabled optional modules and omitted
// extension loading in each executable before publication.
const patchedSQLite = '31500f105439d7e1067091e7a2009acc447bd8708486a1d15964491394d48b22'
const reviewedHosts = {
  'darwin-arm64': 'aaf27220bfa90e673ef39e97dc45f5ea65adcc92c7e20315aa2fe1580b0bba03',
  'linux-arm64': '712b853a6be5e6098f5e397cf46ee81df5ac4bca84c8570e4324da90b0c7bec3',
  'linux-x64': '16c3ce2155c3596ccb0de408c5bce99f1259625af547eadbf2620517063ae0ab'
}
const fts5 = new Set([
  'CVE-2026-152923', 'CVE-2026-154739', 'CVE-2026-154740', 'CVE-2026-154741',
  'CVE-2026-154742', 'CVE-2026-161338', 'CVE-2026-161339', 'CVE-2026-162306'
])

function sqliteDecision(query, hosts, id) {
  if (query.package?.ecosystem !== 'GIT' || query.package.name !== sqlite ||
      query.version !== 'version-3.55.0' || Object.keys(hosts).length !== targets.length) return 'block'
  for (const target of targets) {
    const host = hosts[target]
    if (host?.target !== target || host.version !== '0.2.0-alpha.18' || host.blood !== '0.0.30' || host.sqlite !== '3.55.0' ||
        host.sqliteSource !== patchedSQLite || host.sha256 !== reviewedHosts[target]) return 'block'
  }
  if (id === 'CVE-2026-162312') return 'backported-json-fix'
  if (id === 'CVE-2026-162442') return 'backported-expression-depth-fix'
  if (id === 'CVE-2026-162672') return 'backported-shadow-table-fix'
  if (id === 'CVE-2026-162305') return 'requires-rtree-capability-checks'
  if (id === 'CVE-2026-162307') return 'requires-fts3-fts4-capability-checks'
  return fts5.has(id) ? 'requires-fts5-capability-checks' : 'block'
}

export function inventory() {
  const release = json(join(production, 'release.json'))
  const manifest = join(current, 'manifest.json')
  const record = join(evidence, 'packs', label(release.pack) + '.json')
  assert.equal(digest(manifest), release.manifest)
  assert.equal(digest(record), release.receipt)
  const inputs = nativeInventory()
  const { hosts, listeners, version, run, listenerBuild, base, patch, blood } = inputs
  assert.equal(base, json(manifest).framework.sha256)
  assert.equal(patch, digest(join(root, 'native/prebuilt/runtime.patch.gz')))
  readListeners(inputs)
  const listenerRun = listenerBuild.run
  label(run)
  const lock = join(root, 'standalone/vessel/notice-lock.json')
  const { pinned, crates, temporal, v8, rust } = json(lock)
  assert.deepEqual(Object.keys(hosts).sort(), targets)
  assert.deepEqual(Object.keys(listeners).sort(), targets)
  const components = new Map()
  const git = (name, version) => components.set(name, { package: { ecosystem: 'GIT', name }, version })
  for (const target of targets) {
    const build = json(join(evidence, 'hosts', run, target + '.json'))
    const listener = json(join(evidence, 'listeners', listenerRun, target + '.json'))
    const { info, source } = build
    for (const item of [build, listener]) {
      assert.equal(item.run, item === listener ? listenerRun : run)
      assert.equal(item.target, target)
      replay(item.source)
    }
    assert.equal(build.variant, 'wired')
    assert.equal(listener.output.sha256, listeners[target])
    assert.equal(listener.blood, blood)
    const compiler = '.work/blood/' + blood + '/macos-arm64/blood'
    assert.match(source[compiler], /^[a-f0-9]{64}$/)
    assert.equal(source[compiler], listener.source[compiler])
    assert.equal(source['standalone/vessel/notice-lock.json'], digest(lock))
    assert.equal(source['standalone/lab/hosts/sqlite.sh'], digest(join(root, 'standalone/lab/hosts/sqlite.sh')))
    assert.match(info.sqliteSource, /^[a-f0-9]{64}$/)
    assert.equal(info.sqliteSource, build.build.sqliteSource)
    assert.deepEqual(hosts[target], info)
    assert.equal(info.target, target)
    assert.deepEqual(info.components, { staticEngine: 'rusty_v8 ' + v8, temporal, rust })
    for (const field of ['js','blood','sqlite','sqliteSource','curl','mbedtls']) {
      assert.equal(info[field], hosts[targets[0]][field], 'Review mixed native component versions')
    }
  }
  const host = hosts[targets[0]]
  git(bloodRepo, 'v' + host.blood)
  git(sqlite, 'version-' + host.sqlite)
  git('https://github.com/curl/curl', 'curl-' + host.curl.replaceAll('.', '_'))
  git('https://github.com/Mbed-TLS/mbedtls', 'mbedtls-' + host.mbedtls)
  git('https://github.com/rust-lang/rust', rust)
  for (const path of [...Object.keys(crates), 'v8-' + v8]) {
    const key = path.split('/')[0]
    const [, name, version] = /^(.+)-(\d+\.\d+\.\d+)$/.exec(key)
    components.set(key, { package: { ecosystem: 'crates.io', name }, version })
  }
  assert(components.has('temporal_capi-' + temporal))
  // Include pinned upstream V8 and submodule revisions, including optional
  // build inputs. The Rust license URLs use the toolchain tag queried above.
  for (const { url } of pinned) {
    if (url.startsWith('https://raw.githubusercontent.com/rust-lang/rust/' + rust + '/')) continue
    const [, commit] = /\/([a-f0-9]{40})\//.exec(url)
    components.set(commit, { commit })
  }
  const sanitizer = json(join(production, 'evidence/sanitizers.json'))
  return {
    version, hosts, listeners, queries: [...components.values()],
    sanitizer: { engine: sanitizer.engine, instrument: sanitizer.instrument, targets: Object.keys(sanitizer.records) },
    limits: 'Includes optional build inputs. OSV coverage is incomplete for native and forked code. Review Blood, V8 backports, bundled libraries and system dependencies separately. The retained QuickJS harness does not validate production V8.'
  }
}

// Blood publishes compiler advisories on GitHub that OSV's tag lookup can miss.
// Only interpret the numeric bounds used by upstream. Review any new syntax
// even if an earlier bound in the same record already excludes this version.
function affectsBlood(version, entry) {
  assert.equal(entry.package?.ecosystem, 'other')
  assert.equal(entry.package.name, 'Blood toolchain')
  const bounds = entry.vulnerable_version_range.split(',').map(term => {
    const bound = /^(<=?|>=?|=)?\s*(\d+\.\d+\.\d+)$/.exec(term.trim())
    assert(bound, 'Review unsupported Blood advisory range')
    const [,op,limit] = bound
    const parts = limit.split('.').map(BigInt)
    const diff = version.map((n, i) => n - parts[i]).find(n => n !== 0n) ?? 0n
    if (op === '<') return diff < 0n
    if (op === '<=') return diff <= 0n
    if (op === '>') return diff > 0n
    if (op === '>=') return diff >= 0n
    return diff === 0n
  })
  return bounds.every(Boolean)
}

async function bloodAdvisories(query, request, token) {
  assert.match(query.version, /^v\d+\.\d+\.\d+$/)
  const version = query.version.slice(1).split('.').map(BigInt)
  const endpoint = 'https://api.github.com/repos/anomalyco/blood/security-advisories?per_page=100'
  const seen = new Set(), matches = []
  let url = endpoint
  for (;;) {
    // Send the workflow token only to the fixed GitHub endpoint. A failed
    // check blocks the build even when the public API is rate limited.
    const response = await request(url, {
      redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: token ? { authorization: 'Bearer ' + token } : undefined
    })
    if (response.status !== 200) {
      const quota = []
      for (const name of ['x-ratelimit-remaining', 'x-ratelimit-reset', 'retry-after']) {
        const value = response.headers.get(name)
        if (/^\d{1,12}$/.test(value)) quota.push(name + '=' + value)
      }
      const detail = quota.length ? ' (' + quota.join(', ') + ')' : ''
      throw Error('Blood advisory lookup failed with HTTP ' + response.status + detail)
    }
    const records = await response.json()
    assert(Array.isArray(records) && records.length, 'Missing Blood advisory records')
    for (const { ghsa_id:id, state, withdrawn_at, vulnerabilities, updated_at } of records) {
      assert.match(id, /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/)
      assert(!seen.has(id), 'Duplicate Blood advisory')
      seen.add(id)
      if (state === 'withdrawn') {
        assert(withdrawn_at, 'Missing Blood withdrawal date')
        continue
      }
      assert.equal(state, 'published')
      assert.equal(withdrawn_at, null)
      assert(Array.isArray(vulnerabilities) && vulnerabilities.length, 'Missing Blood advisory range')
      if (vulnerabilities.map(v => affectsBlood(version, v)).some(Boolean)) {
        matches.push({ id, modified:updated_at, query, url:bloodRepo + '/security/advisories/' + id, decision:'block' })
      }
    }
    const links = response.headers.get('link') ?? ''
    const next = /<([^>]+)>;\s*rel\s*=\s*"?next\b/i.exec(links)
    if (!next) {
      assert(!/rel\s*=\s*"?next\b/i.test(links), 'Unexpected Blood advisory pagination')
      break
    }
    // GitHub's next link can use a numeric repository ID. Use just its cursor
    // and always fetch the original repository without additional filters.
    const page = new URL(next[1])
    const cursor = page.searchParams.get('after')
    assert(page.origin === 'https://api.github.com' && cursor, 'Unexpected Blood advisory page')
    const following = endpoint + '&after=' + encodeURIComponent(cursor)
    assert.notEqual(following, url, 'Repeated Blood advisory cursor')
    url = following
  }
  return matches
}

export async function audit({ hosts, queries }, request = fetch, githubToken) {
  const response = await request('https://api.osv.dev/v1/querybatch', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ queries })
  })
  assert.ok(response.ok, 'OSV lookup failed with HTTP ' + response.status)
  const payload = await response.json()
  assert.deepEqual(Object.keys(payload), ['results'], 'Unexpected OSV response')
  const { results } = payload
  assert(Array.isArray(results) && results.length === queries.length && results.length, 'Incomplete OSV response')
  const matches = []
  for (const [i, row] of results.entries()) {
    // OSV returns {} for an empty result. Fail on partial, paginated or
    // unrecognized responses instead of silently dropping unreviewed records.
    assert(row && typeof row === 'object' && !Array.isArray(row) &&
      Object.keys(row).every(k => k === 'vulns') &&
      (!('vulns' in row) || Array.isArray(row.vulns)), 'Incomplete or unexpected OSV result')
    const query = queries[i]
    if (query.package?.name === bloodRepo) matches.push(...await bloodAdvisories(query, request, githubToken))
    for (const { id, modified } of row.vulns ?? []) {
      assert.match(id, /^[A-Za-z0-9_.:-]+$/)
      matches.push({ id, modified, query, url: 'https://osv.dev/vulnerability/' + id,
        decision: sqliteDecision(query, hosts, id) })
    }
  }
  return matches
}

if (process.argv[1] === import.meta.filename) {
  const report = inventory()
  if (process.argv[2] === '--audit') {
    report.matches = await audit(report, fetch, process.env.VESSEL_ADVISORY_TOKEN)
    report.checkedAt = new Date().toISOString()
    console.error('Queried ' + report.queries.length + ' public native inputs. OSV and Blood advisory matches: ' + report.matches.length)
    for (const m of report.matches) {
      console.error(m.decision, m.url)
      if (m.decision === 'block') process.exitCode = 1
    }
    if (report.matches.some(m => m.decision !== 'block')) {
      console.error('Publication requires JSON support and proof that FTS3/4/5, R-Tree and extension loading are unavailable on all three targets.')
    }
  } else assert.equal(process.argv.length, 2, 'Expected --audit or no arguments')
  console.error(report.limits)
  console.log(JSON.stringify(report, null, 2))
}
