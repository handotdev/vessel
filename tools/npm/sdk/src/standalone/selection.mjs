import { standaloneBlockers } from '../routes.mjs'
import { clean } from '../../bin/terminal.mjs'

// The ordinary compiler already resolves the complete application tree.
// A type-only import is gone. An external package is a Node boundary even
// when only one deep route uses it. Explicit standalone still links npm
// packages using its own compatibility and license checks.
const portable = new Set(['react','react/jsx-runtime','react/jsx-dev-runtime','vessel-react',
  'node:sqlite','node:crypto','crypto','node:timers/promises'])

export function selection(manifest,policy,inputs=manifest.serverInputs) {
  const reasons = []
  if (policy !== 'auto') return {policy,selected:policy,reasons}
  const seen = new Set()
  for (const route of manifest.routes) {
    if (route.pending) continue
    const {file,pattern} = route
    const add = (feature,message,chain) => reasons.push({file,pattern,feature,message:clean(message),chain})
    for (const {feature,message} of standaloneBlockers(route)) add(feature,message)
    if (route.prerender) add('prerender',file+' has a public snapshot. Auto keeps it on Node.js.')
    const pending = [[file],...route.layouts.map(layout=>[file,layout])]
    for (const chain of pending) {
      const path = chain.at(-1)
      if (seen.has(path)) continue
      seen.add(path)
      const input = Object.hasOwn(inputs,path) && inputs[path]
      if (!input) {
        add('unknown',file+' has an unresolved build input.',chain)
        continue
      }
      for (const item of input.imports) {
        const name=item.path
        if (!item.external) {
          if (!seen.has(name)) pending.push([...chain,name])
          continue
        }
        if (portable.has(name) && item.kind === 'import-statement') continue
        const via=[...chain,name].map(part=>clean(part))
        const detail=name==='pg'||name.startsWith('pg/') ? 'PostgreSQL uses Node.js TCP sockets.' :
          name==='vessel-react/server' ? 'The server lifecycle uses Node.js.' :
          'Auto keeps this server import on Node.js.'
        add('import',via.join(' → ')+' · '+detail,via)
      }
    }
  }
  return {policy,selected:reasons.length?'node':'standalone',reasons}
}

export function describeRuntime({policy,selected,reasons}) {
  const title = selected==='node' ? 'Blood + Node.js' : 'Blood + V8 executable'
  const lines = reasons.map(item=>item.message)
  return ['Runtime · '+title+' ('+policy+')',...new Set(lines)].join('\n  ')
}
