import { escapeHTML, escapeJSON } from './serialize.mjs'

// A route from another build can import a different copy of React. Browsers
// running older clients send Fetch Metadata but no build ID. Keep plain
// programmatic navigation reads working without either header.
export function needsDocument(manifest, build, destination) {
  if (manifest.dev) return false
  return build == null ? destination === 'empty' : build !== manifest.id
}

// Clients without a build check already open the destination with a GET
// when a successful response has no route. Never ask them to repeat a POST.
export function documentFallback(actionData) {
  return actionData ? { error:{ status:422, title:'Check your form', detail:actionData.error } } : { reload:true }
}

export function htmlDocument(markup, state, manifest, route) {
  return prepareDocument(manifest, route)(markup, state)
}

// Share build metadata and asset tags across renders of a single route.
// The caller appends the already validated loader JSON for each page.
export function preparePage(manifest, route, options) {
  const info = { build: manifest.id, route: route.browser, index: manifest.index, ...options }
  const prefix = JSON.stringify(info).slice(0, -1) + ',"data":'
  return route.stream ? { prefix, start:documentStart(manifest, route) } : { prefix, document:prepareDocument(manifest, route) }
}

function assetURL(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || /[\\\x00-\x1f\x7f]/.test(path))
    throw new TypeError('Expected a local browser asset path.')
  return escapeHTML(path)
}

// React emits hoisted resources before the page root. Only inspect tag names
// at those boundaries. A style can itself contain text like '<div id="bless">'.
export function metadataLength(markup, state = {}) {
  let offset = 0
  while (offset < markup.length) {
    if (!state.until) {
      // Wait for the longest possible opening tag name and its delimiter.
      const limit = offset + '<script '.length
      if (limit > markup.length) break
      const prefix = typeof markup === 'string' ? markup.slice(offset, limit) : markup.toString('latin1', offset, limit)
      const name = /^<(meta|link|title|script|style)[ />]/.exec(prefix)?.[1]
      if (!name) {
        state.body = true
        break
      }
      state.until = name === 'meta' || name === 'link' ? '>' : '</' + name + '>'
    }
    const end = markup.indexOf(state.until, offset)
    // Leave just enough bytes for a closing tag split between chunks.
    if (end < 0) return Math.max(offset, markup.length - state.until.length + 1)
    offset = end + state.until.length
    state.until = null
  }
  return offset
}

// The embedded runtime can reuse the static asset tags for a warm route.
// React metadata, body markup and the hydration snapshot remain per request.
export function documentStart(manifest, route) {
  const css = route.browser.css.map(path => `<link rel="stylesheet" data-bless-css href="${assetURL(path)}">`).join('')
  const boot = route.browser.islands ? route.js[0] : manifest.boot
  // WebKit fetches module hints even when the reader disables scripting.
  const preload = route.js.filter(path => path !== boot).map(path => `<link rel="modulepreload" media="(scripting)" href="${assetURL(path)}">`).join('')
  const scripts = route.js.length ? preload + `<script src="${assetURL(boot)}" type="module"` : ''
  return {
    head:'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    body(nonce = '') {
      const tags = scripts ? scripts + nonce + '></script>' : ''
      return css + tags + '</head><body>'
    }
  }
}

export function documentEnd(escaped, nonce = '') {
  return `<script id="__bless" type="application/json"${nonce}>${escaped}</script></body></html>`
}

export function prepareDocument(manifest, route) {
  const start = documentStart(manifest, route)
  const body = start.body()
  return (markup, state) => {
    const split = metadataLength(markup)
    const page = start.head + markup.slice(0, split) + body + markup.slice(split)
    if (!route.js.length)
      return page + '</body></html>'
    return page + documentEnd(escapeJSON(state))
  }
}

const messages = {
  400: ['Invalid request', 'Check the address and submitted data, then try again.'],
  401: ['Sign in required', 'Sign in and open this page again.'],
  403: ['Access denied', 'Check your permissions and open this page directly on the site.'],
  404: ['Page not found', 'This address does not match an available page.'],
  405: ['Method not allowed', 'Use one of the methods listed in the Allow header.'],
  413: ['Request too large', 'Send a smaller request or fewer form fields.'],
  415: ['Unsupported form format', 'Use a supported HTML form encoding for this page.'],
  500: ['Something went wrong', 'This page could not be loaded. Try again or go home.'],
  503: ['Temporarily busy', 'Try again in a moment.'],
  504: ['Request timed out', 'The server took too long to respond.']
}

export function problemDetails(status, hint) {
  const [title, message] = messages[status] ?? ['Request failed', 'Check the request and try again.']
  const detail = hint || message
  return { status, title, detail }
}

export function problemDocument({ status, title, detail }, watch = '') {
  status = escapeHTML(status)
  title = escapeHTML(title)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${status} · ${title}</title><style>body{color:#201f20;background:#fbf8f2;font:17px/1.5 system-ui;margin:12vh auto;padding:24px;max-width:620px}h1{font:500 clamp(34px,6vw,60px)/1.05 Georgia,serif;letter-spacing:-.04em;margin:.5em 0}p{white-space:pre-wrap;overflow-wrap:anywhere}a,b{color:#ab2326}a{margin-right:20px}</style></head><body><main><b>✦　${status}</b><h1>${title}</h1><p>${escapeHTML(detail)}</p><a href="/">Go home</a><a href="">Try again</a></main>${watch}</body></html>`
}
