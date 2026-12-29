import { renderToReadableStream } from 'react-dom/server'
import { isPromise, isProxy } from 'node:util/types'
import { pendingFor } from './cache.mjs'
import { documentEnd, metadataLength } from './document.mjs'
import { encodeLoader, escapeHTML, escapeJSON, serialize } from './serialize.mjs'

// A streaming loader may start independent reads and return their promises
// as top-level fields. Give React stable promises and a separate, immutable
// snapshot for hydration. Do not execute getters or traverse proxies twice.
export function deferredLoader(value, signal, cached) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || isProxy(value)) return
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return
  const fields = Object.getOwnPropertyDescriptors(value)
  const pending = new Map()
  for (const key of Object.keys(fields)) {
    const field = fields[key]
    if (!isPromise(field.value)) continue
    const job = Promise.resolve(field.value)
    // A sibling may fail validation or the request may be abandoned.
    job.catch(() => {})
    pending.set(key, job)
    field.value = null
  }
  if (!pending.size) return
  signal.throwIfAborted()
  if (cached) throw new TypeError('Deferred data cannot use a shared cache. Await the values or remove the cache export.')
  const { data, json } = encodeLoader(Object.create(proto, fields), true, isProxy)
  const snapshot = JSON.parse(json)
  const work = []
  for (const [key, job] of pending) {
    const field = job.then(result => {
      signal.throwIfAborted()
      const encoded = encodeLoader(result, true, isProxy)
      snapshot[key] = JSON.parse(encoded.json)
      return encoded.data
    })
    data[key] = field
    work.push(field)
  }
  const ready = pendingFor(Promise.all(work), signal, () => {}).then(() => serialize(snapshot))
  ready.catch(() => {})
  return { data, keys:serialize([...pending.keys()]), ready }
}

// Keep exactly the same React root as hydrateRoot. Adding document siblings
// to the server tree would change React's useId paths. Only the leading
// metadata may need to span chunks. Never decode and re-encode the body.
export function framePage(start, snapshot, nonce, check) {
  const attribute = nonce ? ' nonce="' + escapeHTML(nonce) + '"' : ''
  const metadata = {}
  let pending
  function frame(bytes, output, final) {
    if (!pending) output.enqueue(Buffer.from(start.head))
    if (pending?.length) bytes = Buffer.concat([pending, bytes])
    const used = metadataLength(bytes, metadata)
    if (used) output.enqueue(bytes.subarray(0, used))
    if (!metadata.body && !final) {
      // Copy only the partial tag so we can release the rest of this chunk.
      pending = Buffer.from(bytes.subarray(used))
      return
    }
    output.enqueue(Buffer.from(start.body(attribute)))
    if (used < bytes.length) output.enqueue(bytes.subarray(used))
    pending = undefined
  }
  return new TransformStream({
    transform(chunk, output) {
      check()
      if (metadata.body) return output.enqueue(chunk)
      frame(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength), output, false)
    },
    async flush(output) {
      const state = typeof snapshot === 'function' ? await snapshot() : snapshot
      check()
      if (!metadata.body) frame(Buffer.alloc(0), output, true)
      output.enqueue(Buffer.from(documentEnd(escapeJSON(state), attribute)))
    }
  })
}

export async function streamPage(tree, start, snapshot, nonce, signal) {
  let failure
  const check = () => {
    signal.throwIfAborted()
    if (failure) throw failure
  }
  const content = await renderToReadableStream(tree, {
    nonce, signal,
    // Never let React include private error messages from a failed boundary
    // in HTML. The caller can still use the error page before commitment.
    onError(error) { failure ??= error || new Error('Page render failed.') }
  })
  content.allReady.catch(() => {})
  return content.pipeThrough(framePage(start, snapshot, nonce, check))
}
