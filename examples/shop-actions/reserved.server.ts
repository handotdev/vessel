import { randomBytes } from "node:crypto"
import { db, lifetime, token } from "./catalog.server"
import { write } from "./writer.server"

// An empty shelf needs a stable identity before the first form. Keep
// unused reservations short and bounded. A real saved pick promotes the
// same key, so losing the POST response cannot strand the first record.
const pendingSeconds = 30 * 60
const maxPending = 16_384

// Each worker owns its SQLite connection. Keep only these fixed statements
// and replace them if a failed rollback made the worker discard the handle.
function prepare(sql: Awaited<ReturnType<typeof db>>) {
  return {
    sql,
    // Read the key and its records in the same snapshot while another
    // replica might promote a pending shelf or delete its last pick.
    shelf: sql.prepare(`
      SELECT p.slug, p.rowid AS position FROM sessions AS s
      LEFT JOIN picks AS p ON p.session = s.id
      WHERE s.id = ? AND s.expires > unixepoch()
      UNION ALL SELECT NULL, NULL FROM pending_shelves WHERE id = ? AND expires > unixepoch()
      ORDER BY position DESC
    `),
    // If two initial pages set different keys, check both keys and all
    // saved records in one snapshot. The active shelf may be empty.
    overlap: sql.prepare(`
      SELECT s.id, s.expires - unixepoch() AS remaining, p.slug, p.rowid AS position
      FROM sessions AS s LEFT JOIN picks AS p ON p.session = s.id
      WHERE s.id IN (SELECT value FROM json_each(?)) AND s.expires > unixepoch()
      UNION ALL SELECT id, 0, NULL, NULL FROM pending_shelves WHERE id = ? AND expires > unixepoch()
      ORDER BY position DESC
    `),
    reserve: sql.prepare(`
      INSERT INTO pending_shelves
      SELECT ?, unixepoch() + ?
      WHERE (SELECT count(*) FROM pending_shelves) < ?
        AND NOT EXISTS (SELECT 1 FROM pending_shelves WHERE expires <= unixepoch())
    `),
    prune: sql.prepare(`DELETE FROM pending_shelves WHERE id IN (
      SELECT id FROM pending_shelves WHERE expires <= unixepoch() LIMIT 64
    )`),
    count: sql.prepare("SELECT count(*) AS n FROM pending_shelves"),
    create: sql.prepare("INSERT INTO pending_shelves VALUES (?, unixepoch() + ?)"),
    active: sql.prepare("SELECT 1 FROM sessions WHERE id = ? AND expires > unixepoch()"),
    claim: sql.prepare("DELETE FROM pending_shelves WHERE id = ? AND expires > unixepoch()"),
    expire: sql.prepare("DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE expires <= unixepoch() LIMIT 64)"),
    activate: sql.prepare("INSERT INTO sessions VALUES (?, unixepoch() + ?)"),
    first: sql.prepare("INSERT INTO first_saves(session,slug) VALUES (?, ?)"),
    save: sql.prepare("INSERT INTO picks VALUES (?, ?) ON CONFLICT(session, slug) DO NOTHING"),
    remove: sql.prepare("DELETE FROM picks WHERE session = ? AND slug = ?")
  }
}

let cached: ReturnType<typeof prepare> | undefined
async function queries() {
  const sql = await db()
  if (cached?.sql !== sql) cached = prepare(sql)
  return cached
}

// Two tabs can open with no cookies. A slow initial response can replace
// runout even after the other tab has saved. Give each reservation an
// independent cookie name as well as the original, backward-compatible one.
function tabs(request: Request) {
  const header = request.headers.get("cookie") ?? ""
  const keys = new Map<string, string>()
  for (const [, name, value] of header.matchAll(/(?:^|;\s*)(runout_tab_[a-f0-9]{24})=([a-f0-9]{48})(?=;|$)/g)) {
    keys.set(name, value)
    if (keys.size > 32) throw new Response(null, { status: 409 })
  }
  return keys
}

function selected(q: ReturnType<typeof prepare>, request: Request, primary: string) {
  const header = request.headers.get("cookie") ?? ""
  if (header.indexOf("runout_tab_") === header.lastIndexOf("runout_tab_")) return
  const keys = tabs(request)
  const ids = [...keys.values()]
  if (!ids.includes(primary)) return
  const rows = q.overlap.all(JSON.stringify(ids), primary)
  // The late page's unused key may already have been pruned. It grants
  // no access. The browser must still present the saved shelf's own
  // credential and that session must be live. Never merge active keys.
  const active = rows.filter(row => Number(row.remaining) > 0)
  const id = String(active[0]?.id ?? primary)
  if (active.some(row => row.id !== id)) throw new Response(null, { status: 409 })
  return { keys, id, remaining: Number(active[0]?.remaining ?? 0), rows: active.length ? active : rows }
}

function cookie(request: Request, headers: Headers, name: string, value: string, seconds: number) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : ""
  headers.append("Set-Cookie", `${name}=${value}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${seconds}${secure}`)
}

export async function readPicks(request: Request, headers: Headers) {
  const q = await queries()
  const id = token(request)
  headers.set("Cache-Control", "private, no-store")
  if (id) {
    const shared = selected(q, request, id)
    const rows = shared?.rows ?? q.shelf.all(id, id)
    if (shared?.remaining && request.method === "GET") {
      if (shared.id !== id) cookie(request, headers, "runout", shared.id, shared.remaining)
      for (const [name, key] of shared.keys) {
        if (key !== shared.id) cookie(request, headers, name, "", 0)
      }
    }
    if (rows.length) return rows[0].slug === null ? [] : rows.map(row => String(row.slug))
  }
  if (request.method !== "GET") return []
  const previous = tabs(request)
  const random = randomBytes(36).toString("hex")
  const created = random.slice(0, 48)
  // Acquire the writer before touching the shelf. Cleanup and insertion
  // share the same transaction even when another worker has the last slot.
  await write(q.sql, request.signal, () => {
    if (q.reserve.run(created, pendingSeconds, maxPending).changes) return
    q.prune.run()
    if (Number(q.count.get()?.n) >= maxPending) {
      throw new Response(null, { status: 503, headers: { "Retry-After": "60", "Cache-Control": "private, no-store" } })
    }
    q.create.run(created, pendingSeconds)
  })
  cookie(request, headers, "runout", created, lifetime)
  cookie(request, headers, "runout_tab_" + random.slice(48), created, lifetime)
  for (const name of previous.keys()) cookie(request, headers, name, "", 0)
  return []
}

export async function setPick(request: Request, slug: string, saved: boolean) {
  const primary = token(request)
  if (!primary) throw new Response(null, { status: 401 })
  const q = await queries()
  return write(q.sql, request.signal, () => {
    // Resolve again after acquiring the writer. A different request may
    // have promoted one of the reservations while this one was waiting.
    const shared = selected(q, request, primary)
    const id = shared?.id ?? primary
    const active = q.active.get(id)
    if (!active) {
      if (!saved || q.claim.run(id).changes !== 1) throw new Response(null, { status: 409 })
      if (shared) for (const key of shared.keys.values()) {
        if (key !== id) q.claim.run(key)
      }
      q.expire.run()
      q.activate.run(id, lifetime)
      q.first.run(id, slug)
    }
    if (saved) {
      const inserted = q.save.run(id, slug)
      if (!active && inserted.changes !== 1) throw Error("The first record was not saved")
    } else {
      q.remove.run(id, slug)
    }
  })
}
