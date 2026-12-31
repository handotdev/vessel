import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from '@babel/parser'
import { sourceFile } from '../../standalone/vessel/product.mjs'

// The registry and the local generator start from a checksum-verified SDK.
// Stage the same framework sources that the workspace tests exercise, only
// adapting the public product name. Keep the original native ABI and assets.
export const frameworkFiles = [
  'delivery.mjs', 'widget-plan.mjs', 'widget-server.mjs', 'widget-client.mjs',
  'action.mjs', 'form-page.mjs', 'multipart.mjs', 'tree.mjs', 'list-view.mjs', 'list-shape.mjs', 'list-plan.mjs', 'static-view.mjs', 'stream-page.mjs',
  'assets.mjs', 'build.mjs', 'cache.mjs', 'client.mjs', 'compile-plugins.mjs',
  'dev.mjs', 'dev-entry.mjs', 'dev-browser-issue.mjs', 'dev-diagnostics.mjs', 'dev-issues.mjs',
  'dev-outputs.mjs', 'dev-overlay.mjs', 'dev-overlay-styles.mjs', 'explain.mjs',
  'document.mjs', 'export.mjs', 'footprint.mjs', 'index.d.ts', 'index.mjs', 'origin.mjs', 'responses.mjs', 'server-limits.mjs',
  'renderer.mjs', 'server-node.mjs', 'server.d.ts', 'shutdown.mjs',
  'serialize.mjs', 'standalone/bundle.mjs', 'standalone/diagnostics.mjs', 'standalone/inspect.mjs', 'standalone/manifest.mjs', 'standalone/renderer.mjs', 'standalone/shims/sqlite.mjs', 'standalone/shared-cache.mjs', 'standalone/web-http.mjs',
  'manifest.mjs', 'match.mjs', 'redirects.mjs', 'routes.mjs', 'routing-config.mjs', 'runtime.mjs', 'serve.mjs', 'split.mjs', 'trace.mjs'
]

// Keep locations stable for diagnostics. Only drop standalone explanations
// from the npm copy of our own modules. A parser distinguishes source comments
// from template contents, regular expressions and embedded programs.
export function packagedSource(code) {
  const { comments } = parse(code, { sourceType:'module', attachComment:false })
  if (comments.some(c => /copyright|licen[cs]e|spdx|all rights reserved|@preserve|^!/i.test(c.value))) return code
  let cursor = 0, out = ''
  for (const comment of comments) {
    if (comment.type !== 'CommentLine' || !/^ [a-z]/i.test(comment.value) || /[@#]/.test(comment.value)) continue
    const from = comment.start - comment.loc.start.column
    if (code.slice(from, comment.start).trim()) continue
    out += code.slice(cursor, from)
    cursor = comment.end
  }
  return out + code.slice(cursor)
}

export function stageFramework(sdk) {
  const path = join(sdk, 'package.json')
  const pkg = JSON.parse(readFileSync(path, 'utf8'))
  const { name } = pkg
  if (!['vesseljs','vessel-react'].includes(name)) throw Error('Unrecognized Vessel SDK package.')
  const source = JSON.parse(readFileSync(join(import.meta.dirname, '../../packages/blessjs/package.json'), 'utf8'))
  pkg.repository = { type: 'git', url: 'git+https://github.com/handotdev/vessel.git' }
  pkg.exports['./server'] = source.exports['./server']
  writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n')
  for (const file of frameworkFiles) {
    const dest = join(sdk, 'src', file)
    let code = readFileSync(join(import.meta.dirname, '../../packages/blessjs/src', file), 'utf8')
    if (file === 'standalone/bundle.mjs') {
      // The registry and the local installer use different optimized
      // resolvers. Share the entry and the guidance for incompatible packages.
      const entry = /^function bootstrap\(root, manifest\) \{[\s\S]*?^\}/m
      const hint = /^const fallback = '[^'\n]+'$/m
      const release = readFileSync(dest, 'utf8')
      if (!entry.test(code) || !entry.test(release)) throw Error('Review the standalone entry point.')
      if (!hint.test(code) || !hint.test(release)) throw Error('Review the standalone build hint.')
      // Only the registry CLI supports --runtime. The checkout wraps a
      // frozen file dependency. Check its original hint before replacing it.
      const checkout = name === 'vesseljs'
      const original = code.match(hint)[0]
      if (!original.includes('bless build and bless start')) throw Error('Review the standalone recovery commands.')
      const fallback = original.replace('bless build and bless start',
        checkout ? 'npm run build and npm start' : 'npx vessel build --runtime node and npm start')
      const expected = checkout
        ? "const fallback = 'For Node-only dependencies use vessel build and vessel start --engine node.'"
        : fallback
      if (expected !== release.match(hint)[0]) throw Error('Review the packaged Node recovery command.')
      const bootstrap = code.match(entry)[0]
      const define = `'process.env.NODE_ENV':'"production"'`
      if (!release.includes(define)) throw Error('Review standalone build mode defines.')
      code = "import { buildModeDefines } from '../split.mjs'\n" +
        release.replace(hint, () => fallback).replace(entry, () => bootstrap).replace(define,'...buildModeDefines(false)')
    }
    if (file === 'build.mjs') code = code.replaceAll('.bless-gzip', '.vessel-gzip')
    if (['compile-plugins.mjs', 'footprint.mjs', 'widget-plan.mjs'].includes(file)) code = code.replaceAll("'blessjs/", "'" + name + "/")
      .replaceAll("'blessjs'", "'" + name + "'")
    // The workspace renderer already uses the standalone request optimizations.
    if (['assets.mjs', 'manifest.mjs', 'origin.mjs', 'serve.mjs', 'explain.mjs', 'standalone/inspect.mjs'].includes(file))
      code = sourceFile('src/' + file, code)
    if (['runtime.mjs', 'shutdown.mjs', 'standalone/renderer.mjs', 'standalone/shims/sqlite.mjs'].includes(file)) code = code.replaceAll('Bless ·', 'Vessel ·')
    if (file === 'client.mjs') code = code.replace("'Bless'", "'Vessel'")
      .replace('application/vnd.bless+json', 'application/vnd.vessel+json')
    if (name === 'vessel-react' && file.endsWith('.mjs')) code = packagedSource(code)
    writeFileSync(dest, code)
  }
}
