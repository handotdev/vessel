import assert from 'node:assert/strict'
import test from 'node:test'
import { bloodVersion, runtimeVersion } from '../native/toolchain.mjs'
import { audit, inventory } from '../.github/scripts/native-inventory.mjs'

const report = inventory()
const blood = report.queries.find(q => q.package?.name === 'https://github.com/anomalyco/blood')
const upstream = 'https://api.github.com/repos/anomalyco/blood/security-advisories?per_page=100'
const sqlite = report.queries.find(q => q.package?.name === 'https://github.com/sqlite/sqlite')
const curl = report.queries.find(q => q.package?.name === 'https://github.com/curl/curl')
const known = 'CVE-2026-152923'
const success = results => async () => Response.json({ results })
const query = (entry, hosts = report.hosts, id = known) =>
  audit({ hosts, queries: [entry] }, success([{ vulns: [{ id }] }]))

test('native inventory covers locked Rust packages, V8 revisions and upstream library tags', () => {
  const { hosts, listeners, queries, sanitizer } = report
  assert.deepEqual(Object.keys(hosts), ['darwin-arm64', 'linux-arm64', 'linux-x64'])
  assert.deepEqual(Object.keys(listeners), Object.keys(hosts))
  assert.equal(report.version, runtimeVersion)
  assert(queries.some(q => q.package?.name === 'https://github.com/anomalyco/blood' && q.version === 'v' + bloodVersion))
  for (const host of Object.values(hosts)) assert.equal(host.blood, bloodVersion)
  assert.equal(sqlite.version, 'version-3.55.0')
  assert.equal(curl.version, 'curl-8_24_0')
  assert(queries.some(q => q.version === 'mbedtls-4.1.2'))
  assert(queries.some(q => q.package?.name === 'temporal_capi' && q.version === '0.2.3'))
  assert(queries.some(q => q.package?.name === 'v8' && q.version === '158.1.0'))
  assert(queries.some(q => q.commit === '297f7771e10071f09a77a53b3d1955957e4ceca5'))
  assert.equal(queries.length, new Set(queries.map(q => JSON.stringify(q))).size)
  assert.equal(sanitizer.engine, 'QuickJS-NG 0.18.0')
})

test('only public input identifiers are queried, with exact order for OSV response mapping', async () => {
  const matches = await audit(report, async (url, options) => {
    if (url === upstream) {
      assert.equal(options.redirect, 'error')
      assert.equal(options.body, undefined)
      return Response.json([advisory('< 0.0.1')])
    }
    assert.equal(url, 'https://api.osv.dev/v1/querybatch')
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.deepEqual(JSON.parse(options.body), { queries: report.queries })
    return Response.json({ results: report.queries.map(q => q === curl ? { vulns: [{ id: 'TEST-1' }] } : {}) })
  })
  assert.equal(matches.length, 1)
  assert.deepEqual(matches[0].query, curl)
  assert.equal(matches[0].decision, 'block')
})

function advisory(range, id = 'GHSA-3fm7-8g2x-5g6g') {
  return { ghsa_id:id, state:'published', withdrawn_at:null, updated_at:'2026-12-28T19:35:13Z',
    vulnerabilities:[{ package:{ ecosystem:'other', name:'Blood toolchain' }, vulnerable_version_range:range }] }
}

function checkBlood(version, get) {
  return audit({ queries:[{ ...blood, version:'v' + version }], hosts:report.hosts },
    async url => url === 'https://api.osv.dev/v1/querybatch' ? Response.json({results:[{}]}) : get(url))
}

test('only Blood advisory pages can receive the read-only CI token', async () => {
  const input = { hosts: report.hosts, queries: [blood] }
  const token = 'test-only'
  for (const credential of [undefined, token]) {
    const pages = []
    const matches = await audit(input, async (url, options) => {
      assert.equal(options.redirect, 'error')
      const auth = new Headers(options.headers).get('authorization')
      if (url === 'https://api.osv.dev/v1/querybatch') {
        assert.equal(auth, null)
        assert.ok(!options.body.includes(token))
        return Response.json({results:[{}]})
      }
      assert.equal(auth, credential ? 'Bearer ' + credential : null)
      assert.equal(options.body, undefined)
      pages.push(url)
      if (url === upstream) {
        const link = '<https://api.github.com/repositories/1493371032/security-advisories?after=page%2B2&state=draft>; rel="next"'
        return Response.json([advisory('< 0.0.1')], {headers:{link}})
      }
      assert.equal(url, upstream + '&after=page%2B2')
      return Response.json([advisory('>= 0.0.1', 'GHSA-8f2p-m5hr-pj66')])
    }, credential)
    assert.equal(pages.length, 2)
    assert.equal(matches.length, 1)
    assert.equal(matches[0].decision, 'block')
    assert.ok(!JSON.stringify(matches).includes(token))
  }
})

test('an unavailable Blood feed blocks release and reports only numeric quota information', async () => {
  const input = { hosts: report.hosts, queries: [blood] }
  for (const status of [403, 429]) {
    let attempts = 0
    await assert.rejects(audit(input, async url => {
      if (url !== upstream) return Response.json({ results: [{}] })
      attempts++
      return new Response('unexpected private content', {status, headers:{
        'x-ratelimit-remaining':'0', 'x-ratelimit-reset':'1893456000', 'retry-after':'invalid value'
      }})
    }, 'test-only'), error => {
      assert.match(error.message, new RegExp('HTTP ' + status))
      assert.match(error.message, /x-ratelimit-remaining=0/)
      assert.match(error.message, /x-ratelimit-reset=1893456000/)
      assert.doesNotMatch(error.message, /test-only|unexpected private|invalid value|retry-after/)
      return true
    })
    assert.equal(attempts, 1)
  }
})

test('a published Blood advisory blocks an affected pin even when OSV returns no match', async () => {
  const records = () => Response.json([advisory('<= 0.0.23')])
  const [match] = await checkBlood('0.0.23', records)
  assert.equal(match.id, 'GHSA-3fm7-8g2x-5g6g')
  assert.equal(match.decision, 'block')
  assert.equal(match.query.version, 'v0.0.23')
  assert.equal(match.url, 'https://github.com/anomalyco/blood/security/advisories/' + match.id)
  assert.deepEqual(await checkBlood('0.0.24', records), [])
  assert.deepEqual(await checkBlood('0.0.26', records), [])
  const multiple = advisory('< 0.0.23')
  multiple.vulnerabilities.push(...advisory('0.0.26').vulnerabilities)
  assert.equal((await checkBlood('0.0.26', () => Response.json([multiple]))).length, 1)
})

test('pins a compiler outside all three December 30 Blood advisory ranges', async () => {
  const entries = ['GHSA-cjp6-mwgm-9966','GHSA-xh9g-vrx9-f333','GHSA-vxf9-xjvc-7xfx']
  const records = () => Response.json(entries.map(id => advisory('<= 0.0.26', id)))
  const blocked = await checkBlood('0.0.26', records)
  assert.deepEqual(blocked.map(m => m.id), entries)
  assert(blocked.every(m => m.decision === 'block'))
  assert.deepEqual(await checkBlood(bloodVersion, records), [])
})

test('the listener and V8 hosts use a compiler outside the December 31 Blood advisory ranges', async () => {
  const ids = [
    'GHSA-rfwf-qxc5-m37h', 'GHSA-mq3g-3x9j-x2rh', 'GHSA-g8fj-h9pw-wf75',
    'GHSA-g7fm-gc7q-44g5', 'GHSA-6cm7-gxgr-vvg9', 'GHSA-6gpg-65jr-9r2f',
    'GHSA-fh5c-w35h-j4m2', 'GHSA-mqvp-pjv7-rg64', 'GHSA-q227-638j-wvfx',
    'GHSA-7gx4-v2c3-hjjc', 'GHSA-v33x-2cfc-g365', 'GHSA-hh62-5ghf-rc9x'
  ]
  const records = () => Response.json(ids.map(id => advisory('<= 0.0.28', id)))
  const blocked = await checkBlood('0.0.28', records)
  assert.deepEqual(blocked.map(m => m.id), ids)
  assert(blocked.every(m => m.decision === 'block'))
  assert.deepEqual(await checkBlood('0.0.29', records), [])
  assert.deepEqual(await checkBlood(bloodVersion, records), [])
  assert.equal(blood.version, 'v' + bloodVersion)
  for (const host of Object.values(report.hosts)) assert.equal(host.blood, bloodVersion)
})

test('the pinned compiler clears the four January 1 Blood advisories', async () => {
  const ids = [
    'GHSA-jrgg-cg7q-72fw', 'GHSA-rc92-4mg4-7277',
    'GHSA-q6xh-4cr9-gqgc', 'GHSA-44pw-pmqq-h9f9'
  ]
  const records = () => Response.json(ids.map(id => advisory('<= 0.0.29', id)))
  const blocked = await checkBlood('0.0.29', records)
  assert.deepEqual(blocked.map(m => m.id), ids)
  assert(blocked.every(m => m.decision === 'block'))
  assert.deepEqual(await checkBlood('0.0.30', records), [])
  assert.deepEqual(await checkBlood(bloodVersion, records), [])
})

test('Blood ranges compare numeric versions, skip withdrawals and include later pages', async () => {
  const earlier = advisory('>= 0.0.16, <= 0.0.22')
  const withdrawn = { ...advisory('>= 0.0.1', 'GHSA-g3q9-9p8c-499c'), state:'withdrawn', withdrawn_at:'2026-12-29T00:00:00Z' }
  const later = advisory('> 0.0.23, < 0.0.100', 'GHSA-8f2p-m5hr-pj66')
  const next = upstream + '&after=next'
  const link = '<https://api.github.com/repositories/1493371032/security-advisories?per_page=100&after=next>; rel="next"'
  const get = url => {
    if (url === upstream) return Response.json([earlier, withdrawn], {headers:{link}})
    assert.equal(url, next)
    return Response.json([later])
  }
  assert.deepEqual(await checkBlood('0.0.9', get), [])
  assert.deepEqual((await checkBlood('0.0.16', get)).map(m => m.id), [earlier.ghsa_id])
  assert.deepEqual((await checkBlood('0.0.26', get)).map(m => m.id), [later.ghsa_id])
  assert.deepEqual(await checkBlood('0.0.100', get), [])
})

test('missing, incomplete or unsupported upstream records cannot produce a clean native audit', async () => {
  const record = advisory('>= 1.0.0')
  for (const invalid of [[], {}, [null], [{ ...record, vulnerabilities:[] }], [advisory('> 1.0.0, unknown')],
    [advisory('0.0.x')], [{ ...record, state:'draft' }], [{ ...record, state:'withdrawn' }], [record, record],
    [{ ...record, vulnerabilities:[{ package:{ name:'other' }, vulnerable_version_range:'< 1.0.0' }] }]]) {
    await assert.rejects(checkBlood('0.0.26', () => Response.json(invalid)))
  }
  await assert.rejects(checkBlood('0.0.26', () => new Response('', { status:503 })), /503/)
  for (const next of [upstream, 'https://example.org/private?after=next']) {
    let calls = 0
    await assert.rejects(checkBlood('0.0.26', () => {
      assert.equal(++calls, 1)
      return Response.json([record], {headers:{link:'<' + next + '>; rel="next"'}})
    }))
    assert.equal(calls, 1)
  }
})

test('SQLite decisions require the exact advisory, upstream tag, patched source and all three reviewed binaries', async () => {
  const reviewed = [
    [known, 'requires-fts5-capability-checks'],
    ['CVE-2026-162305', 'requires-rtree-capability-checks'],
    ['CVE-2026-162306', 'requires-fts5-capability-checks'],
    ['CVE-2026-162307', 'requires-fts3-fts4-capability-checks'],
    ['CVE-2026-162312', 'backported-json-fix'],
    ['CVE-2026-162442', 'backported-expression-depth-fix'],
    ['CVE-2026-162672', 'backported-shadow-table-fix']
  ]
  for (const [id, decision] of reviewed) {
    const result = async (hosts, entry = sqlite) => (await query(entry, hosts, id))[0].decision
    assert.equal(await result(report.hosts), decision)
    assert.equal(await result(report.hosts, curl), 'block')
    assert.equal(await result(report.hosts, { ...sqlite, version: 'version-3.55.1' }), 'block')
    for (const target of Object.keys(report.hosts)) {
      for (const field of ['sha256', 'sqliteSource', 'sqlite', 'version', 'blood']) {
        const hosts = structuredClone(report.hosts)
        hosts[target][field] = '0'.repeat(64)
        assert.equal(await result(hosts), 'block', id + ' ' + target + ' ' + field)
      }
      const hosts = structuredClone(report.hosts)
      delete hosts[target]
      assert.equal(await result(hosts), 'block')
    }
  }
})

test('an unreviewed SQLite advisory still blocks alongside capability checks and a backport', async () => {
  const ids = ['CVE-2026-161338', 'TEST-UNREVIEWED', 'CVE-2026-161339', 'CVE-2026-162312']
  const matches = await audit({ hosts: report.hosts, queries: [sqlite] },
    success([{ vulns: ids.map(id => ({ id })) }]))
  assert.deepEqual(matches.map(match => match.decision), [
    'requires-fts5-capability-checks', 'block', 'requires-fts5-capability-checks', 'backported-json-fix'
  ])
})

test('service errors, malformed reports and partial responses cannot produce a clean audit', async () => {
  const input = { queries: [sqlite], hosts: report.hosts }
  await assert.rejects(audit(input, async () => new Response('', { status: 503 })), /503/)
  await assert.rejects(audit(input, async () => { throw Error('offline') }), /offline/)
  await assert.rejects(audit(input, async () => new Response('not JSON')))
  await assert.rejects(audit(input, async () => Response.json({ error: 'partial', results: [{}] })))
  for (const results of [undefined, [], [{}, {}], [null], [{ error: 'failed' }], [{ vulns: null }],
    [{ vulns: [{}] }], [{ next_page_token: 'partial' }]]) {
    await assert.rejects(audit(input, success(results)))
  }
  assert.deepEqual(await audit(input, success([{}])), [])
})
