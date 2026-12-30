import type { DatabaseSync } from "node:sqlite"

// Give each connection short turns at the lock. If another process keeps
// it, let readers through between turns. Only one waiter per connection
// should enter SQLite at a time. No transaction may outlive a sync turn.
const waiting = new WeakMap<DatabaseSync, Promise<void>>()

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

export async function write<T>(sql: DatabaseSync, signal: AbortSignal, apply: () => T, until = performance.now() + 2000) {
  let release: (() => void) | undefined
  try {
    for (;;) {
      check(signal, until)
      const earlier = waiting.get(sql)
      if (earlier && !release) {
        await earlier
        continue
      }
      try {
        sql.exec("BEGIN IMMEDIATE")
        break
      } catch (error) {
        if (!busy(sql, error)) throw error
        if (!release) waiting.set(sql, new Promise<void>(done => { release = done }))
        await new Promise<void>(done => setTimeout(done, 12))
      }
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
    if (release) {
      waiting.delete(sql)
      release()
    }
  }
}
