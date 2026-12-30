import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse } from '@babel/parser'
import { standaloneBlockers } from '../routes.mjs'
import { shims } from './compiler-inputs.mjs'
import { clean } from '../../bin/terminal.mjs'

// The ordinary compiler already resolves the complete application tree.
// A type-only import is gone. An external package is a Node boundary even
// when only one deep route uses it. Explicit standalone still links npm
// packages using its own compatibility and license checks.
const portable = new Set(['react','react/jsx-runtime','react/jsx-dev-runtime','vessel-react'])

// A partial module can expose some, but not all, exports. Inspect only files
// that the production graph says have a live import of a partial module.
// Use the linker's export list and the original name, including re-exports.
const partial = new Set(['node:sqlite','node:crypto','crypto','node:timers/promises'])
function builtinImports(root,file) {
  const plugins=['importAttributes']
  if (/\.[cm]?tsx?$/.test(file)) plugins.push('typescript')
  if (/\.[cm]?[jt]sx$/.test(file)) plugins.push('jsx')
  let statements
  try {
    const source=readFileSync(resolve(root,file),'utf8')
    statements=parse(source,{plugins,sourceType:'unambiguous',allowReturnOutsideFunction:true,attachComment:false}).program.body
  } catch {
    // A dev edit can replace the file, and esbuild may support additional
    // syntax. Keep uncertain imports on Node without printing any source.
    return new Map()
  }
  const result=new Map()
  for (const item of statements) {
    const name=item.source?.value
    if (!partial.has(name) || item.importKind==='type' || item.exportKind==='type') continue
    const allowed=shims.get(name.replace(/^node:/,''))
    const missing=result.get(name) ?? new Set()
    if (item.type==='ExportAllDeclaration') missing.add('a wildcard export')
    for (const field of item.specifiers ?? []) {
      if (field.importKind==='type' || field.exportKind==='type') continue
      const imported=field.imported ?? (field.type==='ExportSpecifier' ? field.local : undefined)
      const key=imported?.name ?? imported?.value
      if (!allowed?.includes(key)) missing.add(key ?? (field.type==='ImportDefaultSpecifier'?'a default import':'a namespace import'))
    }
    result.set(name,missing)
  }
  return result
}

export function selection(manifest,policy,root,inputs=manifest.serverInputs) {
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
      let builtins
      for (const item of input.imports) {
        const name=item.path
        if (!item.external) {
          if (!seen.has(name)) pending.push([...chain,name])
          continue
        }
        if (portable.has(name) && item.kind === 'import-statement') continue
        const via=[...chain,name].map(part=>clean(part))
        if (partial.has(name) && item.kind === 'import-statement') {
          builtins ??= builtinImports(root,path)
          const missing = builtins.get(name)
          if (missing?.size === 0) continue
          const reason = missing ? 'Requires Node.js for '+[...missing].join(', ')+'.'
            : 'Unable to verify the imported names. Auto keeps this import on Node.js.'
          add('import',via.join(' → ')+' · '+reason,via)
          continue
        }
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
