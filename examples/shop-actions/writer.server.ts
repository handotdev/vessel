import { DatabaseSync } from "node:sqlite"

// Node and current executables can give other requests a turn quickly.
// Older executables have only the throwing exec API. Let SQLite handle
// short bursts there before asking the worker to retry.
const legacyHost = typeof process.versions === "undefined" && !("tryBeginImmediate" in DatabaseSync.prototype)
export const writerWaitMs = legacyHost ? 450 : 5

function begin(sql: DatabaseSync & { tryBeginImmediate?: () => boolean }) {
  if (sql.tryBeginImmediate) return sql.tryBeginImmediate()
  try {
    sql.exec("BEGIN IMMEDIATE")
    return true
  } catch (error) {
    if (!busy(sql, error)) throw error
    return false
  }
}

// Only one waiter per connection enters SQLite. A transaction never crosses an await.
type Line = Set<() => void>
const waiting = new WeakMap<DatabaseSync, Line>()

function unavailable() {
  return new Response(null, { status: 503, headers: { "Retry-After": "1", "Cache-Control": "private, no-store" } })
}

function busy(sql: DatabaseSync, error: unknown) {
  const failure = error as { code?: string, errcode?: number }
  // SQLite keeps the primary code in the low byte. Opening a WAL during
  // recovery can report SQLITE_BUSY_RECOVERY (261) instead of SQLITE_BUSY (5).
  const code = failure?.errcode
  return failure?.code === "ERR_SQLITE_ERROR" && typeof code === "number" &&
    Number.isSafeInteger(code) && code > 0 && (code & 0xff) === 5 && !sql.isTransaction
}

// SQLite can decline a journal transition immediately even when a lock
// timeout is configured. Only retry this fixed statement, before migrations.
export async function enableWal(sql: DatabaseSync, until = performance.now() + 1500) {
  let timeout: number | undefined
  try {
    for (let delay = 2; performance.now() < until; delay = Math.min(delay * 2, 20)) {
      try {
        sql.exec("PRAGMA journal_mode = WAL")
        return
      } catch (error) {
        if (!busy(sql, error)) throw error
        if (until - performance.now() <= delay) break
        if (timeout === undefined) {
          // The native host may have spent almost the full budget. Give
          // subsequent attempts no additional synchronous lock wait.
          timeout = Number(sql.prepare("PRAGMA busy_timeout").get()?.timeout)
          sql.exec("PRAGMA busy_timeout = 0")
        }
        await new Promise<void>(done => setTimeout(done, delay))
      }
    }
    throw unavailable()
  } finally {
    if (timeout !== undefined) sql.exec("PRAGMA busy_timeout = " + timeout)
  }
}

function check(signal: AbortSignal, until: number) {
  signal.throwIfAborted()
  if (performance.now() >= until) throw unavailable()
}

// The head retries a busy BEGIN. Other visitors keep their own deadlines
// and can leave the line without waking everyone or taking the head's turn.
function wait(signal: AbortSignal, until: number, line?: Line) {
  return new Promise<void>((resolve, reject) => {
    check(signal, until)
    const left = Math.ceil(until - performance.now())
    const timer = setTimeout(line ? expire : resume, line ? left : Math.min(12, left))
    function clear() {
      clearTimeout(timer)
      signal.removeEventListener("abort", cancel)
      line?.delete(resume)
    }
    function resume() {
      clear()
      resolve()
    }
    function cancel() {
      clear()
      reject(signal.reason)
    }
    function expire() {
      clear()
      reject(unavailable())
    }
    signal.addEventListener("abort", cancel, { once: true })
    line?.add(resume)
  })
}

export async function write<T>(sql: DatabaseSync, signal: AbortSignal, apply: () => T, until = performance.now() + 2000) {
  let line = waiting.get(sql)
  // A visitor that leaves before promotion must not release someone else's turn.
  if (line) await wait(signal, until, line)
  try {
    for (;;) {
      check(signal, until)
      if (begin(sql)) break
      if (!line) {
        line = new Set()
        waiting.set(sql, line)
      }
      await wait(signal, until)
    }

    // A failure here may have an uncertain outcome. Never call apply again.
    try {
      check(signal, until)
      const result = apply()
      if (result instanceof Promise) throw Error("SQLite writes must be synchronous")
      sql.exec("COMMIT")
      return result
    } catch (error) {
      try {
        if (sql.isTransaction) sql.exec("ROLLBACK")
      } catch {
        sql.close()
      }
      throw error
    }
  } finally {
    if (line) {
      const next = line.values().next().value
      if (next) next()
      else waiting.delete(sql)
    }
  }
}
