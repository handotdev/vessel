import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathname } from './match.mjs'
import { internal, token, unsafe } from './redirects.mjs'
export { prepareRouting, routeRedirect } from './redirects.mjs'

const file = 'vessel.config.json'
const aliases = path => path.replace(/\/:([A-Za-z_]\w*)(\*)?(?=\/|$)/g,
  (_, name, rest) => rest ? '/[...' + name + ']' : '/[' + name + ']')

function invalid(message) {
  throw new Error(`${file}: ${message}`)
}

function keys(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`${label} must be an object.`)
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) invalid(`Unknown ${label} property "${key}". Expected ${allowed.join(' or ')}.`)
}

function redirect(value, index) {
  const label = `redirects[${index}]`
  keys(value, ['source', 'destination', 'permanent'], label)
  const { source, destination, permanent = false } = value
  if (typeof permanent !== 'boolean') invalid(`${label}.permanent must be a boolean.`)
  if (typeof source !== 'string' || !source.startsWith('/') || !pathname(source) || internal(source))
    invalid(`${label}.source must be an app path outside /_bless/.`)
  const pattern = aliases(source === '/' ? source : source.replace(/\/$/, ''))
  const names = new Set()
  const parts = pattern === '/' ? [] : pattern.slice(1).split('/')
  for (const [i, part] of parts.entries()) {
    if (/^[A-Za-z0-9_~-][A-Za-z0-9._~-]*$/.test(part)) continue
    const match = /^\[(\.\.\.)?([A-Za-z_]\w*)\]$/.exec(part)
    if (!match || (match[1] && i !== parts.length - 1))
      invalid(`${label}.source expects literals, [name] or a final [...name].`)
    if (names.has(match[2])) invalid(`Duplicate parameter in ${label}.source: ${part}.`)
    names.add(match[2])
  }

  // Validate the original path before URL parsing can hide dot segments.
  // No substitutions are permitted in the scheme, host or port.
  const bad = () => invalid(`${label}.destination must be a safe /path or absolute HTTP(S) URL without credentials.`)
  if (typeof destination !== 'string' || !destination.isWellFormed() || unsafe.test(destination) || /\s/.test(destination)) bad()
  const origin = /^https?:\/\/(?:\[[0-9a-f:]+\]|[a-z0-9._-]+)(?::\d+)?(?=[/?#]|$)/i.exec(destination)?.[0] ?? ''
  if (origin ? !URL.canParse(origin) : !destination.startsWith('/')) bad()
  const rest = destination.slice(origin.length)
  const path = rest.split(/[?#]/, 1)[0]
  const decoded = pathname(path || '/')
  if (!decoded || (!origin && internal(decoded))) bad()
  const template = aliases(path) + rest.slice(path.length)
  const literal = template.replace(token, part => {
    if (!parts.includes(part)) invalid(`${label}.destination uses undeclared parameter ${part}.`)
    return ''
  })
  if (/[\[\]]/.test(literal)) invalid(`Invalid parameter in ${label}.destination.`)
  return { source: pattern, destination: origin + template, permanent }
}

function limits(value) {
  if (value === undefined) return
  const valid = bytes => Number.isSafeInteger(bytes) && bytes >= 0
  if (valid(value)) return { '*':value }
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length)
    invalid('maxInitialJsBytes must be a nonnegative integer or a nonempty map of page routes to byte limits.')
  for (const [pattern,bytes] of Object.entries(value)) {
    if (pattern !== '*' && (!pattern.startsWith('/') || !pathname(pattern) || pattern.includes('?') || pattern.includes('#')))
      invalid('maxInitialJsBytes keys must be exact page patterns like "/blog/[slug]" or "*".')
    if (!valid(bytes)) invalid(`maxInitialJsBytes for ${pattern} must be a nonnegative integer.`)
  }
  return value
}

// Build limits are deliberately separate from request routing. Configuring
// a byte budget alone works with standalone and static builds.
export function readConfig(root) {
  const path = join(root, file)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return {}
  if (!stat.isFile()) invalid('Expected a regular file, not a directory or symlink.')
  const text = readFileSync(path, 'utf8')
  let config
  try { config = JSON.parse(text) } catch { invalid('Expected valid JSON.') }
  keys(config, ['redirects', 'trailingSlash', 'maxInitialJsBytes', 'runtime'], 'config')
  const { runtime } = config
  if (runtime !== undefined && !['auto','node','standalone'].includes(runtime))
    invalid('runtime must be "auto", "node" or "standalone".')
  const budget = limits(config.maxInitialJsBytes)
  const { redirects = [], trailingSlash = 'ignore' } = config
  if (!['always', 'never', 'ignore'].includes(trailingSlash))
    invalid('trailingSlash must be "always", "never" or "ignore".')
  if (!Array.isArray(redirects)) invalid('redirects must be an array.')
  const options = runtime ? {budget,runtime} : {budget}
  if (!redirects.length && trailingSlash === 'ignore') return options
  const rules = redirects.map(redirect)
  const seen = new Set()
  for (const { source } of rules) {
    const shape = source.replace(token, '[$1]')
    if (seen.has(shape)) invalid(`Duplicate redirect source: ${source}.`)
    seen.add(shape)
  }
  return { routing:{redirects:rules,trailingSlash}, ...options }
}

export function readRouting(root) {
  return readConfig(root).routing
}
