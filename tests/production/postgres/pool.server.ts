// This database runs in the test driver's network namespace, with no host port.
import { Pool } from "pg"
import { writeFileSync } from "node:fs"
import { onShutdown } from "vessel-react/server"

const replica = process.env.REPLICA!
let submissions = 0
const pool = new Pool({
  host: "127.0.0.1", port: 5432, database: "trial", user: "trial",
  application_name: replica, max: 3, connectionTimeoutMillis: 1500
})
pool.on("error", () => console.log("Trial pool released a disconnected client"))
onShutdown(async () => {
  await pool.end()
  if (process.env.TRIAL_COUNT_ACTIONS) writeFileSync(replica + ".actions", String(submissions))
  writeFileSync(replica + ".closed", "closed")
})

function identity(request: Request) {
  const token = request.headers.get("cookie")?.match(/(?:^|;\s*)trial=(t[0-9]+)(?:;|$)/)?.[1]
  if (!token) throw new Response(null, {status:401})
  return token
}

export async function current(request: Request) {
  const {rows} = await pool.query<{owner:string,revision:number}>(
    "SELECT owner,revision FROM members WHERE token=$1 AND active", [identity(request)]
  )
  if (!rows[0]) throw new Response(null, {status:401})
  return rows[0]
}

export async function save(request: Request, form: URLSearchParams) {
  submissions++
  const operation = form.get("operation"), revision = form.get("revision")
  if (!operation || !/^[a-z0-9-]{1,50}$/.test(operation) || !revision || !/^\d{1,7}$/.test(revision))
    return {error:"Invalid fields"}
  const token = identity(request)
  const client = await pool.connect()
  let discard = false
  // A disconnect on a checked-out connection is independent of a pool error.
  client.on("error", disconnected)
  function disconnected() { discard = true }
  try {
    await client.query("BEGIN")
    const {rows} = await client.query<{owner:string,revision:number}>(
      "SELECT owner,revision FROM members WHERE token=$1 AND active FOR UPDATE", [token]
    )
    const member = rows[0]
    if (!member) throw new Response(null, {status:401})
    // The cookie still selects the row. Reject a form rendered for another
    // account even if the new account happens to have the same revision.
    const expected = form.getAll("expectedOwner")
    if (expected.length !== 1 || expected[0] !== member.owner) throw new Response(null, {status:409})
    const args = [member.owner, operation, Number(revision)+1]
    const prior = await client.query("SELECT revision FROM journal WHERE owner=$1 AND operation=$2",args.slice(0,2))
    if (prior.rowCount || member.revision!==Number(revision)) {
      await client.query("ROLLBACK")
      if (prior.rows[0]?.revision===args[2]) return
      return {error:"Refresh the record"}
    }
    await client.query("INSERT INTO journal(owner,operation,revision) VALUES ($1,$2,$3)",args)
    await client.query("UPDATE members SET revision=revision+1 WHERE owner=$1",[member.owner])
    await client.query("COMMIT")
  } catch (error) {
    try { await client.query("ROLLBACK") } catch { discard = true }
    if (error instanceof Response) throw error
    // No generic retry. A missing acknowledgement must be reconciled first.
    throw new Response(null,{status:503})
  } finally {
    client.off("error",disconnected)
    client.release(discard)
  }
}
