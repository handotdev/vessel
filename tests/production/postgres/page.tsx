import type { ActionContext, LoadContext, PageProps } from "vessel-react"
import { current, save } from "./pool.server"

export async function load({request}: LoadContext) {
  return current(request)
}

export async function action({request, formData}: ActionContext) {
  return save(request, formData)
}

export default function Page({data, actionData}: PageProps<typeof load, typeof action>) {
  return (
    <main>
      <h1>{data.owner}</h1>
      <output>{data.revision}</output>
      {actionData && <p role="alert">{actionData.error}</p>}
    </main>
  )
}
