// Copied into the private fault fixture only. Keep exception text, session
// keys, request data and SQL out of the evidence, including on a second error.
import { DatabaseSync } from "node:sqlite"
import { db } from "./catalog.server"

export async function observe<T>(request: Request, stage: "entry" | "shelf", run: () => Promise<T>) {
  const index = request.headers.get("x-trial-index")
  let sql: DatabaseSync | undefined
  let limit: number | undefined
  try {
    if (stage === "shelf" && request.headers.get("x-trial-hold") === "shelf-limit") {
      sql = await db()
      limit = Number(sql.prepare("PRAGMA max_page_count").get()?.max_page_count)
      const pages = Number(sql.prepare("PRAGMA page_count").get()?.page_count)
      sql.exec("PRAGMA max_page_count=" + pages)
    }
    return await run()
  } catch (error) {
    try {
      if (index && /^[0-9]{1,10}$/.test(index)) {
        const fault = error as {code?: string, errcode?: number}
        const code = fault?.code === "ERR_SQLITE_ERROR" && Number.isSafeInteger(fault.errcode) ? fault.errcode! : 0
        const markers = new DatabaseSync(process.env.TRIAL_MARKERS!, { timeout: 500 })
        try { markers.prepare("INSERT INTO failures VALUES (?,?,?)").run(Number(index), stage, code) }
        finally { markers.close() }
      }
    } catch { /* The original error must still reach the framework. */ }
    throw error
  } finally {
    if (limit !== undefined && sql?.isOpen) sql.exec("PRAGMA max_page_count=" + limit)
  }
}
