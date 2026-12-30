import type { ReactNode } from 'react'
import { Counter } from './Counter'
import './store.css'
export default function Layout({children}:{children:ReactNode}) {
  return <main>
    <header><a href="/catalog/1">Vessel Outfitters</a>
      <nav><a href="/search?q=Trail&category=gear">Search</a><a href="/account">Account</a><a href="/cart">Cart</a></nav>
      <aside><Counter /></aside>
    </header>
    {children}
  </main>
}
