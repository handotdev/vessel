import type { ActionContext, LoadContext, PageProps } from "vessel-react"
import { account, apply, entered, logout } from "./ledger.server"

export function load({request}: LoadContext) {
  return account(request)
}

export async function action({request, formData, headers}: ActionContext) {
  const until = await entered(request, formData)
  if (formData.get("intent") === "logout") {
    await logout(request, formData, until)
    headers.append("Set-Cookie", "trial=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0")
    headers.set("Location", "/")
    return
  }
  return apply(request, formData, until)
}

// The shop layout already renders page.actionData.error as an alert.
export default function Account({data}: PageProps<typeof load, typeof action>) {
  return (
    <main>
      <h1>My account</h1>
      <output data-owner={data.owner}>{data.revision}</output>
      <form method="post">
        <input type="hidden" name="expectedOwner" value={data.owner}/>
        <input type="hidden" name="revision" value={data.revision}/>
        <button name="operation" value={"revision-" + data.revision}>Update account</button>
        <button name="operation" value={"alternate-" + data.revision}>Save alternate</button>
        <button name="operation" value="invalid.operation">Check validation</button>
        <button name="intent" value="logout">Log out</button>
      </form>
    </main>
  )
}
