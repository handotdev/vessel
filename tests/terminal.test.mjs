import assert from 'node:assert/strict'
import test from 'node:test'
import { stripVTControlCharacters } from 'node:util'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clean, elapsed, failureMessage, terminal } from '../tools/npm/terminal.mjs'

function capture({ env = {}, columns = 80, depth = 24, isTTY = true } = {}) {
  let result = ''
  const ui = terminal({ isTTY, columns, getColorDepth: () => depth, write: text => { result += text } }, env)
  ui.header('0.2.0-alpha.2', ['my-app', 'Development', 'Blood'])
  ui.write(ui.rows([['Local', ui.bold('http://127.0.0.1:3000')]]))
  ui.success('Ready', 123)
  return result
}

test('the mark adapts to true color, indexed color and basic terminals', () => {
  const primary = capture()
  assert.match(primary, /\x1b\[38;2;255;100;121m/)
  assert.match(capture({ depth: 8 }), /\x1b\[38;5;204m/)
  assert.match(capture({ depth: 4 }), /\x1b\[91m/)
  const plain = stripVTControlCharacters(primary)
  assert.equal(plain, capture({ env: { NO_COLOR: '1' } }))
  assert.match(plain, /Vessel  0.2.0-alpha.2/)
  assert.match(plain, /my-app  ·  Development  ·  Blood/)
  assert.match(plain, /Ready in 123 ms/)
})

test('the two-tone mark is centered and leaves a clear line before the URL', () => {
  const plain = capture({ env: { NO_COLOR: '1' } })
  assert.deepEqual(plain.split('\n').slice(0, 6), [
    '',
    '  ▜█▖  ▗█▛  Vessel  0.2.0-alpha.2',
    '   ▜█▙▟█▛   my-app  ·  Development  ·  Blood',
    '    ▝██▘',
    '',
    '  Local  http://127.0.0.1:3000'
  ])
  for (const depth of [24, 8, 4]) assert.equal(stripVTControlCharacters(capture({ depth })), plain)
  assert.match(capture({ columns: 44 }), /✦/)
  assert.match(capture({ columns: 45 }), /▜█▖/)
})

test('logs stay plain even when a runner sets FORCE_COLOR', () => {
  for (const options of [{ isTTY: false, env: { FORCE_COLOR: '3' } }, { env: { CI: '1' } }, { env: { TERM: 'dumb' } }]) {
    const log = capture(options)
    assert.doesNotMatch(log, /[\x1b▟█▙]/)
    assert.match(log, /http:\/\/127\.0\.0\.1:3000/)
  }
})

test('compact headers keep the actionable URL on one line', () => {
  const copy = stripVTControlCharacters(capture({ columns: 32 }))
  assert.match(copy, /✦ Vessel/)
  assert.match(copy, /Development · Blood/)
  for (const line of copy.split('\n')) assert.ok(line.length <= 32, line)
  assert.equal(elapsed(1304), '1.30 s')
})

test('user-provided labels cannot move the cursor or change the window title', () => {
  assert.equal(clean('app\x1b[2J\r\n\x1b]0;title\x07'), 'app')
})

test('write failures keep the first error and report space without guessing a cause', () => {
  const build = 'Failed to write to output file: open dist/entry.js: no space left on device'
  const wrapped = new Error('Build stopped', { cause: Object.assign(Error('write'), { code: 'ENOSPC' }) })
  for (const error of [new Error(build + '\n' + build), wrapped]) {
    const message = failureMessage(error)
    assert.ok(message.startsWith(error.message + '\n'))
    assert.equal(message.match(/Free up space/g)?.length, 1)
    assert.match(message, /\d+ MiB available on the working directory volume/)
  }
  const quota = Object.assign(Error('Cannot write'), { code: 'EDQUOT' })
  assert.match(failureMessage(quota), /quota/)
  const watch = Object.assign(Error('Too many watches'), { code: 'ENOSPC', syscall: 'watch' })
  assert.doesNotMatch(failureMessage(watch), /MiB|Free up space/)
  assert.doesNotMatch(failureMessage(wrapped, ''), /MiB/)
  const other = Error('A page says no space left on device')
  other.cause = other
  assert.equal(failureMessage(other), other.message)
})

test('an internal signing error suggests checking disk space and preserves the original error', () => {
  const text = 'Command failed: /usr/bin/codesign -s - --timestamp=none --identifier org.vessel.app dist/shop\n' +
    'dist/shop: internal error in Code Signing subsystem\n'
  const message = failureMessage(Error(text))
  assert.ok(message.startsWith(text))
  assert.match(message, /Check available space/)
  assert.doesNotMatch(message, /Free up space|caused by/)
  const other = text.replace('internal error in Code Signing subsystem','invalid signature')
  assert.equal(failureMessage(Error(other)), other)
})

test('a failed standalone build exits once and prints the storage remedy on stderr', () => {
  // Exercise the same CLI entrypoint as the installer. Fault only the builder.
  const dir = mkdtempSync(join(tmpdir(), 'vessel-space-'))
  try {
    mkdirSync(join(dir, 'bin'))
    mkdirSync(join(dir, 'src/standalone'), { recursive: true })
    for (const file of ['terminal.mjs','vessel.mjs'])
      copyFileSync(new URL('../tools/npm/' + file, import.meta.url), join(dir, 'bin', file))
    writeFileSync(join(dir, 'package.json'), '{"name":"demo","version":"1.0.0"}')
    copyFileSync(new URL('../packages/blessjs/src/shutdown.mjs', import.meta.url), join(dir,'src/shutdown.mjs'))
    writeFileSync(join(dir, 'bin/runtimes.json'), '{}')
    writeFileSync(join(dir, 'src/standalone/package.mjs'),
      "export function buildStandalone() { throw Object.assign(Error('write failed'), {code:'ENOSPC'}) }")
    const result = spawnSync(process.execPath, ['bin/vessel.mjs','build','--standalone','--offline'],
      {cwd:dir,encoding:'utf8',env:{PATH:process.env.PATH,CI:'1'}})
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /^Vessel · write failed\nFree up space/)
    assert.equal(result.stderr.match(/MiB available/g)?.length, 1)
    assert.doesNotMatch(result.stderr, /Built |\x1b/)
  } finally {
    rmSync(dir, {recursive:true, force:true})
  }
})

test('the installer reports a quota error without suggesting a network retry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vessel-quota-'))
  try {
    for (const name of ['bin','template','runtime']) mkdirSync(join(dir, name))
    for (const file of ['terminal.mjs','create.mjs'])
      copyFileSync(new URL('../tools/npm/' + file, import.meta.url), join(dir, 'bin', file))
    writeFileSync(join(dir, 'package.json'), '{"version":"1.0.0"}')
    writeFileSync(join(dir, 'template/package.json'), '{}')
    writeFileSync(join(dir, 'runtime/starter-lock.json'), '{"packages":{"":{}}}')
    writeFileSync(join(dir, 'quota.mjs'), `
      import fs from 'node:fs'
      import { syncBuiltinESMExports } from 'node:module'
      fs.mkdirSync = () => { throw Object.assign(Error('mkdir failed'), {code:'EDQUOT'}) }
      syncBuiltinESMExports()
    `)
    const result = spawnSync(process.execPath, ['--import','./quota.mjs','bin/create.mjs','project','--no-install'],
      {cwd:dir,encoding:'utf8',env:{PATH:process.env.PATH,CI:'1'}})
    assert.equal(result.status, 1)
    assert.match(result.stderr, /^create-vessel-app · mkdir failed\nCheck your storage quota/)
    assert.doesNotMatch(result.stderr, /network/)
    assert.doesNotMatch(result.stdout, /Next steps/)
  } finally {
    rmSync(dir, {recursive:true, force:true})
  }
})
