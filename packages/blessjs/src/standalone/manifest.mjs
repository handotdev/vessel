// Packaging is the only caller. Neither runtime needs build diagnostics,
// filesystem discovery or the archive writer to serve a request.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { nativeRoutes, pageArchive, pageTarget, prerenderFiles } from '../manifest.mjs'
import { prepareRouting, routeRedirect } from '../redirects.mjs'
import { checkStandaloneRoutes } from '../routes.mjs'

// The checkout generator still accepts in-memory page records. The npm
// writer supplies a file-backed reader for the same validated offsets.
function readArchive(file, total) {
  const data = readFileSync(file)
  if (data.length !== total) throw Error('Prerendered pages changed during packaging.')
  return (offset, length, gzip) => {
    const item = data.subarray(offset,offset+length)
    if (gzip) item[9] = 255
    return item
  }
}

// A public file can have priority over a dynamic page but never over a
// configured redirect. Only ambiguous requests enter the V8 worker queue.
export function embeddedRoutes(manifest) {
  checkStandaloneRoutes(manifest,{embeddedRouting:true})
  const routing = prepareRouting(manifest.routing)
  function assetId(kind,path) {
    if (kind === 'asset') return '__assets'
    if (!routing) return '__public'
    const target = pageTarget(path,routing)
    if (routeRedirect(routing,target,path)) return '__check'
    if (routing.trailingSlash === 'ignore') return '__public'
    return target.endsWith('/') ? '__add' : '__strip'
  }
  const lines = nativeRoutes(manifest)
  function embedPages(directory, items, info, archive = readArchive) {
    if (!manifest.prerendered?.length) return
    const pages = prerenderFiles(manifest)
    const total = manifest.prerenderBytes
    const count = pages.reduce((n, file) => n + (file.gzip ? 2 : 1), items.length)
    if (count > 131072 || items.reduce((n, item) => n + (item?.length ?? 0), total) > 1024**3)
      throw Error('Prerendered pages exceed the standalone payload limit. Keep fewer paths public or use npm run build and npm start.')
    const slice = archive(join(directory,pageArchive), total)
    function append({offset,bytes,gzip}) {
      const raw = items.push(slice(offset,bytes)) - 1
      return [raw,gzip ? items.push(slice(offset+bytes,gzip,true))-1 : 0]
    }
    for (const [i, page] of manifest.prerendered.entries()) {
      const html = pages[2*i], json = pages[2*i+1]
      lines.push([page.route,'snapshot',page.path,html.target,manifest.id,...append(html),...append(json)])
    }
    info.prerender = { pages:manifest.prerendered.length, bytes:total }
  }
  return { lines, assetId, embedPages }
}
