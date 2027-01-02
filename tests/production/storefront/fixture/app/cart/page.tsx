import type { ActionContext, LoadContext, PageProps } from 'vessel-react'
import { sql } from '../../lib/store.server'

export function load({headers}:LoadContext) {
  headers.set('Cache-Control','private, no-store')
  return {quantity:Number(sql().read.get()!.quantity)}
}

export function action({formData}:ActionContext) {
  const quantity = formData.get('quantity') ?? ''
  if (formData.getAll('quantity').length !== 1 || !/^[1-9]$/.test(quantity))
    return {error:'Enter one digit from 1 to 9'}
  sql().update.run(Number(quantity))
}

export default function Cart({data,actionData}:PageProps<typeof load,typeof action>) {
  return <section>
    <h1>Cart</h1>
    <p id="amount">{data.quantity}</p>
    <form method="post">
      <label>Quantity <input name="quantity" defaultValue={data.quantity}/></label>
      <button>Update</button>
      {actionData && <p role="alert">{actionData.error}</p>}
    </form>
  </section>
}
