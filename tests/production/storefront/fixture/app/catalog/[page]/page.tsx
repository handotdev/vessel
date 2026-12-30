import type { LoadContext, PageProps } from 'vessel-react'
import { sql, type Item } from '../../../lib/store.server'

export function load({params}:LoadContext<"page">) {
  const n = Number(params.page)
  if (!Number.isInteger(n) || n < 1 || n > 100) throw new Response(null,{status:404})
  return {items:sql().catalog.all((n-1)*20) as Item[]}
}

export default function Catalog({data}:PageProps<typeof load>) {
  return <section>
    <h1>Catalog</h1>
    <ul>{data.items.map(item=><li key={item.id} data-item={item.id}>
      <strong>{item.name}</strong><span>{item.category}</span><b>${(item.cents/100).toFixed(2)}</b>
    </li>)}</ul>
  </section>
}
