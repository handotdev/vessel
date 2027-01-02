import { hash, randomInt, randomUUID } from 'node:crypto'
import { existsSync, promises as files, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isNativeError, isProxy } from 'node:util/types'

const key = target => hash('sha256', target, 'hex')
export const roundMs = number => number == null ? null : Math.round(number * 1000) / 1000

export function accessLogEnabled(env = process.env) {
  const value = env.VESSEL_ACCESS_LOG
  if (value === undefined || value === 'off') return false
  if (value === 'json') return true
  throw new Error('Set VESSEL_ACCESS_LOG to json or off.')
}

// node:sqlite exposes result codes on native Errors. This field is advisory.
// Never format a thrown value or inspect messages, SQL, paths or getters.
const isError = Error.isError ?? isNativeError
const sqliteNames = new Map([
  [5,'SQLITE_BUSY'],[6,'SQLITE_LOCKED'],[8,'SQLITE_READONLY'],[10,'SQLITE_IOERR'],
  [11,'SQLITE_CORRUPT'],[13,'SQLITE_FULL'],[14,'SQLITE_CANTOPEN'],
  [19,'SQLITE_CONSTRAINT'],[26,'SQLITE_NOTADB'],
  [266,'SQLITE_IOERR_READ'],[522,'SQLITE_IOERR_SHORT_READ'],[778,'SQLITE_IOERR_WRITE'],
  [1034,'SQLITE_IOERR_FSYNC'],[1546,'SQLITE_IOERR_TRUNCATE'],
  [4618,'SQLITE_IOERR_SHMOPEN'],[4874,'SQLITE_IOERR_SHMSIZE'],
  [5130,'SQLITE_IOERR_SHMLOCK'],[5386,'SQLITE_IOERR_SHMMAP']
])

export function sqliteFailure(error) {
  if (isProxy(error) || !isError(error)) return
  if (Object.getOwnPropertyDescriptor(error,'code')?.value !== 'ERR_SQLITE_ERROR') return
  const result = Object.getOwnPropertyDescriptor(error,'errcode')?.value
  if (!Number.isInteger(result) || result < 1 || result > 0xffff) return
  // The low byte of an extended result is the primary failure class.
  return sqliteNames.get(result) ?? sqliteNames.get(result & 0xff)
}

// One completion record per renderer request. Only include fields from the
// route manifest and the framework. Raw targets, params, headers, application
// errors, request bodies and loader values never enter this record.
export function accessLog(engine, output = process.stdout) {
  let dropped = 0
  return (req, res) => {
    const start = performance.now()
    const requestId = randomUUID()
    const event = { requestId }
    res.setHeader('X-Vessel-Request-Id',requestId)
    res.once('close', () => {
      // A stuck collector must not grow an unbounded logging queue.
      if (output.writableNeedDrain || output.destroyed) { dropped++; return }
      const trace = event.trace
      const outcome = event.timeout ? 'timeout' : event.failed ? 'interrupted' :
        res.writableFinished ? 'complete' : 'disconnected'
      const row = {
        event:'vessel.request', at:new Date().toISOString(), requestId, engine,
        method:req.method, route:event.route ?? null, kind:trace?.kind ?? 'other',
        status:res.headersSent ? res.statusCode : null, outcome,
        durationMs:roundMs(performance.now() - start), handlerMs:trace?.timings.handler,
        cache:trace?.reuse.decision, stoppedAt:trace?.stoppedAt,
        sqlite:event.sqlite, dropped:dropped || undefined
      }
      try {
        output.write(JSON.stringify(row) + '\n')
        dropped = 0
      } catch { dropped++ }
    })
    return event
  }
}

export function traceLog(directory, id, previous) {
  const file = join(directory, 'requests.json')
  const manifest = join(directory, 'manifest.json')
  const inode = statSync(manifest, { throwIfNoEntry:false })?.ino
  // Use a distinct numeric suffix per build, including overlapping dev
  // builds in the same process. The pinned build excludes these files.
  const tmp = file + '.' + randomInt(2 ** 46)
  let queue, retired = false
  // A dev rebuild may arrive after the old rename has already started.
  // Publish in order, even if the two filesystem tasks finish out of order.
  let writing = previous?.retire()?.finally(() => { writing = undefined })
  const entries = new Map()
  const literals = new WeakMap()
  async function publish() {
    let created = false
    try {
      const json = JSON.stringify({ build: id, entries: Object.fromEntries(entries) })
      const handle = await files.open(tmp, 'wx', 0o600)
      created = true
      try { await handle.writeFile(json) }
      finally { await handle.close() }
      // A rebuild can replace the manifest while the disk is busy.
      if ((inode && (await files.stat(manifest)).ino !== inode) || retired) return
      await files.rename(tmp, file)
      created = false
    } catch {
      // A read-only or full volume must not fail a request.
    } finally {
      if (created) await files.unlink(tmp).catch(() => {})
    }
  }
  function flush() {
    // Keep at most one immutable snapshot in flight. While it writes,
    // the existing timer represents all updates to the bounded map.
    if (!queue) return writing
    if (writing) return writing.then(flush)
    clearTimeout(queue)
    queue = undefined
    writing = publish().finally(() => { writing = undefined })
    return writing
  }
  function schedule() {
    if (!queue && !retired) queue = setTimeout(flush, 35).unref()
  }
  return {
    flush,
    retire() {
      retired = true
      clearTimeout(queue)
      queue = undefined
      return writing
    },
    // A stuck diagnostics volume must not hold a shutdown indefinitely.
    // Match the app cleanup budget. An in-flight write still owns its file.
    async drain(timeout = 2000) {
      const pending = flush()
      if (!pending) return
      let timer
      try {
        await Promise.race([pending, new Promise(resolve => { timer = setTimeout(resolve, timeout) })])
      } finally { clearTimeout(timer) }
    },
    complete(entry, reply) {
      entry.reply = reply
      schedule()
    },
    interrupted(entry) {
      // Mutate the original record only. Another response for the same URL
      // may already be newer than the failed stream.
      entry.interrupted = true
      schedule()
    },
    record(target, entry, route) {
      // Only the exact, immutable pattern can share a key across requests.
      // Never retain a query, encoded spelling or parameter value as a key.
      let digest
      if (route && route.pattern === target && !target.includes('[')) {
        digest = literals.get(route)
        if (!digest) {
          digest = key(target)
          literals.set(route, digest)
        }
      } else digest = key(target)
      entries.delete(digest)
      // The caller hands over a fresh record. JSON.stringify formats only
      // the timestamps that survive until the next flush.
      entry.at = new Date()
      entries.set(digest, entry)
      if (entries.size > 128) entries.delete(entries.keys().next().value)
      schedule()
      return entry
    }
  }
}

export function inspectTrace(directory, id, target) {
  const file = join(directory, 'requests.json')
  if (!existsSync(file)) return null
  try {
    const json = JSON.parse(readFileSync(file, 'utf8'))
    return json.build === id ? json.entries[key(target)] ?? null : null
  } catch { return null }
}
