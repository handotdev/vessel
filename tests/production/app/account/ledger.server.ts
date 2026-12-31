// Only the production rehearsal installs these routes, with a disposable store.
// No user identifier or operation ID is accepted as an authorization decision.
import { DatabaseSync } from "node:sqlite"
import { write, writerWaitMs } from "../../lib/writer.server"

let primary: DatabaseSync
function store() {
  if (!primary?.isOpen) primary = new DatabaseSync(process.env.TRIAL_DB!, { timeout: writerWaitMs })
  return primary
}

export async function entered(request: Request, form: URLSearchParams) {
  const db = store()
  const id = form.get("operation") ?? form.get("intent") ?? ""
  const until = performance.now() + 2000
  try {
    await write(db, request.signal, () => {
      db.prepare("INSERT INTO executions VALUES (?)").run(id)
    }, until)
  } catch (error) {
    // Count admission refusals outside the locked database. An admission
    // timeout precedes all application code and has no attempted effect.
    if (error instanceof Response && error.status === 503) {
      const signals = new DatabaseSync(process.env.TRIAL_MARKERS!, { timeout: 1000 })
      try { signals.prepare("INSERT INTO denied VALUES (?)").run(id) }
      finally { signals.close() }
    }
    throw error
  }
  return until
}

export function account(request: Request) {
  const token = request.headers.get("cookie")?.match(/(?:^|;\s*)trial=(t[0-9]+)(?:;|$)/)?.[1]
  const row = token && store().prepare(
    "SELECT owner, revision FROM members WHERE token=? AND expires>unixepoch()"
  ).get(token) as {owner: string, revision: number} | undefined
  if (!row) throw new Response(null, {status: 401})
  return row
}

// Another tab can change the cookie after this form was rendered, even
// while both users have revision zero. Only the session authenticates an
// owner. The submitted field can reject a stale form, never grant access.
function formOwner(request: Request, form: URLSearchParams) {
  const {owner} = account(request)
  const expected = form.getAll("expectedOwner")
  if (expected.length !== 1 || expected[0] !== owner) throw new Response(null, {status: 409})
  return owner
}

// The controller holds a write lock on a *different* file. A durable marker
// tells it exactly when to terminate the child or let the operation continue.
// This blocks synchronously, so no SQLite transaction crosses an await.
function pause(id: string, phase: string) {
  const signals = new DatabaseSync(process.env.TRIAL_MARKERS!, {timeout: 1000})
  const gate = new DatabaseSync(process.env.TRIAL_GATE!, {timeout: 1500})
  try {
    signals.prepare("INSERT INTO reached VALUES (?,?)").run(id, phase)
    gate.exec("BEGIN IMMEDIATE; ROLLBACK")
  } finally {
    signals.close()
    gate.close()
  }
}

export async function apply(request: Request, form: URLSearchParams, until: number) {
  const db = store()
  const owner = formOwner(request, form)
  const id = String(form.get("operation") ?? "")
  const expected = String(form.get("revision") ?? "")
  if (!/^[a-z0-9-]{1,64}$/.test(id) || !/^\d{1,9}$/.test(expected))
    return {error: "Invalid operation"}
  const revision = Number(expected)
  const phase = request.headers.get("x-trial-hold")
  let stage = "attempt"
  let pageLimit: number | undefined
  try {
    // Commit the attempt independently before touching any application state.
    await write(db, request.signal, () => {
      db.prepare("INSERT INTO attempts VALUES (?,?,?)").run(owner, id, revision)
    }, until)
    // Only the rehearsal can request this failure. Constrain the writer
    // connection for one operation, without consuming the host's disk.
    if (phase === "full") {
      pageLimit = Number(db.prepare("PRAGMA max_page_count").get()?.max_page_count)
      const pages = Number(db.prepare("PRAGMA page_count").get()?.page_count)
      db.exec("PRAGMA max_page_count=" + pages)
    }
    stage = "admit"
    const result = await write(db, request.signal, () => {
      stage = "write"
      const prior = db.prepare("SELECT revision FROM journal WHERE owner=? AND operation=?").get(owner, id)
      if (prior) {
        if (prior.revision !== revision + 1) return {error: "Conflicting operation"}
        return
      }
      const result = db.prepare(
        "UPDATE members SET revision=revision+1 WHERE owner=? AND revision=? AND expires>unixepoch()"
      ).run(owner, revision)
      if (!result.changes) return {error: "Stale revision"}
      db.prepare("INSERT INTO journal VALUES (?,?,?)").run(owner, id, revision + 1)
      if (phase === "before") pause(id, phase)
      stage = "commit"
      return "committed" as const
    }, until)
    if (result !== "committed") return result
    stage = "after"
    if (phase === "after") pause(id, phase)
  } catch (error) {
    // Record only a scheduled index, a fixed stage and a numeric SQLite
    // result. Failure to write this optional record cannot mask the error.
    try {
      const match = /^intent-([0-9]{1,10})$/.exec(id)
      if (match) {
        const fault = error as {code?: string, errcode?: number}
        const code = fault?.code === "ERR_SQLITE_ERROR" && Number.isSafeInteger(fault.errcode) ? fault.errcode! : 0
        const signals = new DatabaseSync(process.env.TRIAL_MARKERS!, {timeout: 500})
        try { signals.prepare("INSERT INTO failures VALUES (?,?,?)").run(Number(match[1]), stage, code) }
        finally { signals.close() }
      }
    } catch { /* a full volume can also prevent a second write */ }
    throw error
  } finally {
    if (pageLimit !== undefined && db.isOpen) db.exec("PRAGMA max_page_count=" + pageLimit)
  }
}

export function logout(request: Request, form: URLSearchParams, until: number) {
  const db = store()
  const owner = formOwner(request, form)
  return write(db, request.signal, () => {
    db.prepare("UPDATE members SET expires=0 WHERE owner=?").run(owner)
  }, until)
}
