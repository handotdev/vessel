import { useState } from 'react'
export function Counter() {
  const [count, set] = useState(0)
  return <button id="counter" onClick={()=>set(count+1)}>Cart {count}</button>
}
