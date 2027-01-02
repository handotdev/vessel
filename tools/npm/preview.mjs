// Previews share version labels across local builds. Check the exact public
// pack and the selected archive before extracting or executing the installer.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { json, root } from '../../standalone/vessel/shared.mjs'

export function previewArchive(kind, stage = join(root, '.work/npm-release')) {
  assert(kind === 'compact' || kind === 'bundled')
  const manifest = readFileSync(join(stage, 'manifest.json'))
  const { version, framework, generator } = JSON.parse(manifest)
  const preview = join(stage, 'preview')
  const previews = json(join(preview, 'manifest.json'))
  assert.equal(previews.releaseSha256, createHash('sha256').update(manifest).digest('hex'),
    'Preview belongs to a different build. Rerun npm run pack:npm -- --preview')
  assert.equal(previews.version, version)
  assert.equal(framework.version, version)
  const item = previews[kind]
  assert.equal(item.version, version)
  assert.equal(item.filename, generator.filename)
  assert.match(item.filename, /^create-vessel-app-[a-z0-9.-]+\.tgz$/)
  const file = join(preview, kind === 'compact' ? 'compact' : '.', item.filename)
  const archive = readFileSync(file)
  assert.equal(archive.length, item.size, 'Unexpected preview size')
  if (kind === 'compact') assert(archive.length < 1_000_000)
  assert.equal('sha512-' + createHash('sha512').update(archive).digest('base64'),
    item.integrity, 'Incorrect preview integrity')
  return { file, archive, framework }
}
