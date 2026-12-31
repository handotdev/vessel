import type { LoadContext, PageProps } from 'vessel-react'
import { sql } from '../../lib/store.server'

export function load({request,headers}:LoadContext) {
  headers.set('Cache-Control','private, no-store')
  const sid = request.headers.get('cookie')?.match(/(?:^|;\s*)sid=([a-z0-9]+)(?:;|$)/)?.[1]
  const row = sid && sql().user.get(sid)
  return {user:row ? String(row.username) : 'Sign in'}
}

export default function Account({data}:PageProps<typeof load>) {
  return <section>
    <h1>Account</h1>
    <p id="user">{data.user}</p>
  </section>
}
