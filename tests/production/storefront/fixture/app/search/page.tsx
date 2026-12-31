import type { LoadContext, PageProps } from 'vessel-react'
import { sql, type Item } from '../../lib/store.server'

export function load({request}:LoadContext) {
  const args = new URL(request.url).searchParams
  return {items:sql().search.all('%'+(args.get('q') ?? '')+'%',args.get('category') ?? '') as Item[]}
}

export default function Search({data}:PageProps<typeof load>) {
  return <section>
    <h1>Search</h1>
    <ul>{data.items.map(item=><li key={item.id} data-item={item.id}>
      <strong>{item.name}</strong><span>{item.category}</span><b>${(item.cents/100).toFixed(2)}</b>
    </li>)}</ul>
  </section>
}
