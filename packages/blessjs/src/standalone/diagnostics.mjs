// Only refine known compatibility failures. Keep the resolver's real
// source location and import chain. Do not read user source or env here.
export function deploymentError(chain, text) {
  if (chain.some(path => /(?:^|\/)node_modules\/pg\//.test(path)) &&
      /Unsupported Node import|named ESM import|Unsupported .* import from|Unsupported process\./.test(text))
    return 'The pg driver needs Node.js TCP sockets. Use the regular server for PostgreSQL or a compatible HTTP client with fetch().'
  if (/[/\\]src[/\\]server\.mjs/.test(text) && /["']onShutdown["']/.test(text))
    return 'onShutdown() needs the Node.js shutdown lifecycle. Use the regular server for pool cleanup.'
  if (/Unsupported readFileSync import from "(?:node:)?fs"/.test(text))
    return 'Unsupported readFileSync import from node:fs. For bundled text, use a literal path and readFile from node:fs/promises. Runtime file reads require Node.js.'
  if (/named ESM import from "(?:node:)?fs"/.test(text))
    return 'Only a named ESM import of mkdirSync from "fs" is supported. General filesystem access requires Node.js.'
  const name = text.match(/^Unsupported Node import "((?:node:)?[^"]+)"\./)?.[1]
  if (!name) return text
  const reason = {
    net: 'Raw TCP sockets require Node.js. Use fetch() for HTTP services.',
    tls: 'Raw TLS sockets require Node.js. Use fetch() for HTTPS services.',
    worker_threads: 'This code needs Node.js worker threads. Use the regular server or move the job to a separate service.',
    child_process: 'Spawning processes requires Node.js. Use the regular server or run the command during the build.',
    async_hooks: 'Async context tracking requires Node.js. Pass explicit request context or use the regular server.'
  }[name.replace(/^node:/,'')]
  return typeof reason === 'string' ? `Unsupported Node import "${name}". ${reason}` : text
}
