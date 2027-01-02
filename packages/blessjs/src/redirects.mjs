// The same redirect matcher runs on Node and the embedded V8 engine.
import { indexPatterns, parameters, pathname } from './match.mjs'

export const internal = path => path === '/_bless' || path.startsWith('/_bless/')
export const token = /\[(\.\.\.)?([A-Za-z_]\w*)\]/g
const targetLimit = 8192 // Blood HTTP TARGET_LIMIT
export const unsafe = /[\x00-\x1f\x7f\\]|%(?:25)*(?:00|0a|0d)/i

// A navigation fetch cannot follow a redirect to a site that disallows
// cross-origin requests. Let the browser open the URL as a document.
// Only forward effects the browser must apply before leaving this site.
export function externalPageRedirect(response, base) {
  if (![301,302,303,307,308].includes(response.status)) return
  const { headers } = response
  const location = headers.get('location')
  if (!location) return
  const target = URL.parse(location, base)
  if (!target || target.origin === new URL(base).origin) return
  return { location, cookies: headers.getSetCookie(), clear: headers.get('clear-site-data') }
}

// Compile once per build, outside the serializable manifest. Small tables
// continue to scan in declaration order.
export function prepareRouting(routing) {
  if (!routing?.redirects?.length) return routing
  const match = indexPatterns(routing.redirects, 'source')
  return match ? { ...routing, match } : routing
}

// Check the chain without forwarding intermediate queries. Seeing a rule twice
// also catches unbounded prefix expansion such as /[...p] -> /more/[...p].
function explicit({ redirects, match }, path) {
  let first, seen
  while (true) {
    let rule, params
    if (match) {
      const found = match(path)
      if (!found) return first
      rule = found.route
      params = found.params
    } else {
      rule = redirects.find(item => (params = parameters(item.source, path)))
      if (!rule) return first
    }
    const location = rule.destination.replace(token, (_, rest, name) =>
      rest ? params[name].map(encodeURIComponent).join('/') : encodeURIComponent(params[name]))
    if (location.length > targetLimit) return null
    const result = first ?? { location, status: rule.permanent ? 308 : 307 }
    if (!location.startsWith('/')) return result
    const next = pathname(location.split(/[?#]/, 1)[0])
    if (next === path) return first
    if (!next || internal(next)) return null
    seen ??= new Set()
    if (seen.has(rule)) return null
    seen.add(rule)
    first = result
    path = next
  }
}

export function routeRedirect(routing, target, path) {
  if (!routing || !path || internal(path) || unsafe.test(target)) return null
  const at = target.indexOf('?')
  const raw = at < 0 ? target : target.slice(0, at)
  const query = at < 0 ? '' : target.slice(at + 1)
  let result = routing.redirects?.length && explicit(routing, path)
  if (!result) {
    if (path === '/' || !routing.trailingSlash || routing.trailingSlash === 'ignore') return null
    const slash = routing.trailingSlash === 'always' && !/\.[^/]+$/.test(path)
    if (slash === raw.endsWith('/')) return null
    result = { location: slash ? raw + '/' : raw.slice(0, -1), status: 308 }
  }
  let { location, status } = result
  if (query) {
    const hash = location.indexOf('#')
    const before = hash < 0 ? location : location.slice(0, hash)
    const separator = !before.includes('?') ? '?' : /[?&]$/.test(before) ? '' : '&'
    location = before + separator + query + location.slice(before.length)
  }
  location = location.replace(/[^\x21-\x7e]/gu, encodeURIComponent)
  return location.length <= targetLimit ? { location, status } : null
}

export function resolveRedirect(routing) {
  const table = prepareRouting(routing)
  return (target, path) => routeRedirect(table, target, path)
}
