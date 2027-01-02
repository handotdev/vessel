import assert from 'node:assert/strict'

// These published compilers build a distinct live executable for a regular
// build that prerenders. Do not infer this from missing fields in a report.
// The controller also checks the website lock, tarball and pinned host bytes.
const liveHosts = new Map([
  ['0.2.0-alpha.3', ['0.2.0-alpha.21']],
  ['0.2.0-alpha.5', ['0.2.0-alpha.32']],
  ['0.2.0-alpha.12', ['0.2.0-alpha.33']],
  ['0.2.0-alpha.17', ['0.2.0-alpha.34', '0.2.0-alpha.35']]
])

export function liveOnlyBaseline({ version, runtime }) {
  const versions = liveHosts.get(runtime.version)
  if (!versions) return false
  assert.ok(versions.includes(version), 'Unexpected SDK for the published live-only host')
  assert.equal(runtime.hostSha256, undefined, 'Unexpected candidate descriptor on the published host')
  return true
}
