import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'vessel-version-'))
  t.after(() => rmSync(root, { recursive:true, force:true }))
  const bin = join(root, 'bin'), app = join(root, 'private app')
  mkdirSync(bin)
  mkdirSync(app)
  for (const name of ['vessel.mjs','terminal.mjs'])
    copyFileSync(new URL('../tools/npm/' + name, import.meta.url), join(bin, name))
  const write = (name, data) => writeFileSync(join(bin, name), JSON.stringify(data))
  write('../package.json', { version:'1.2.3' })
  writeFileSync(join(app,'vessel.config.json'), 'invalid on purpose')
  const target = 'linux-x64', file = join(bin, 'vessel-' + target)
  const bytes = 'test listener'
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  writeFileSync(file, bytes, {mode:0o755})
  write('native.json', {blood:'1.0.1', runtime:'2.0.0', listeners:{[target]:sha256}})
  const dir = 'standalone/' + target
  mkdirSync(join(bin, dir), {recursive:true})
  write(dir + '/host.json', {target, blood:'1.0.1', version:'2.0.0'})
  const cache = join(root, 'must stay empty')
  const run = (...args) => {
    const result = spawnSync(process.execPath, [join(bin,'vessel.mjs'), ...args], {
      cwd:app, env:{ VESSEL_RUNTIME_CACHE:cache, HOME:app, FORCE_COLOR:'1', SECRET:'never-print' },
      encoding:'utf8', timeout:10000
    })
    assert.ifError(result.error)
    assert.equal(existsSync(cache), false)
    assert(!result.stdout.includes(root) && !result.stdout.includes('never-print'))
    return result
  }
  const report = () => run('--version','--json','--target',target)
  return { write, target, sha256, file, report, run }
}

test('version reports SDK, compiler and runtime separately without loading the app', t => {
  const { write, target, sha256, file, report, run } = fixture(t)
  const one = report()
  assert.equal(one.status, 0, one.stderr)
  const expected = {version:'1.2.3', node:process.versions.node, target, blood:'1.0.1',
    listenerSha256:sha256, standalone:{ version:'2.0.0', source:'bundled' }}
  assert.deepEqual(JSON.parse(one.stdout), expected)
  assert.equal(one.stderr, '')
  const name = 'vessel-react-runtime-' + target
  write('standalone/' + target + '/host.json', {target, blood:'1.0.0', version:'2.0.0'})
  assert.match(report().stderr, /bundled runtime pin/)
  write('runtimes.json', {[target]:{ name, version:'2.0.0' }})
  assert.deepEqual(JSON.parse(report().stdout), {...expected,
    standalone:{ version:'2.0.0', source:'on-demand', name }})
  write('runtimes.json', {[target]:{ name, version:'2.0.1' }})
  assert.match(report().stderr, /runtime pin/)
  rmSync(file)
  for (const flag of ['-v','--version']) assert.equal(run(flag).stdout, '1.2.3\n')
})

test('version rejects unsupported targets, changed and missing listeners and symlinks', t => {
  const { file, report, run } = fixture(t)
  for (const other of ['../package.json','toString','__proto__','linux-unknown']) {
    const err = run('--version','--json','--target',other)
    assert.equal(err.status, 1)
    assert.equal(err.stdout, '')
    assert.match(err.stderr, /--target/)
  }
  function rejected() {
    const err = report()
    assert.equal(err.status, 1)
    assert.equal(err.stdout, '')
    assert.match(err.stderr, /listener/)
    assert(!err.stderr.includes(file))
  }
  writeFileSync(file, 'wrong listener')
  rejected()
  rmSync(file)
  rejected()
  writeFileSync(file + '.copy', 'test listener', {mode:0o755})
  symlinkSync(file + '.copy', file)
  rejected()
})
