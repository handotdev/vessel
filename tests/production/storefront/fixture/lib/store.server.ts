import { DatabaseSync } from 'node:sqlite'

function connect() {
  const path = process.env.STORE_DB
  if (!path) throw Error('Missing test database')
  const db = new DatabaseSync(path, {timeout:1500})
  db.exec('PRAGMA synchronous=FULL')
  return {
    catalog:db.prepare('SELECT id,name,category,cents FROM items ORDER BY id LIMIT 20 OFFSET ?'),
    search:db.prepare('SELECT id,name,category,cents FROM items WHERE name LIKE ? AND category = ? ORDER BY id LIMIT 20'),
    user:db.prepare('SELECT username FROM sessions WHERE sid = ?'),
    read:db.prepare('SELECT quantity FROM cart WHERE id = 1'),
    update:db.prepare('UPDATE cart SET quantity = ? WHERE id = 1')
  }
}
let prepared:ReturnType<typeof connect> | undefined
export function sql() {
  return prepared ??= connect()
}
export type Item = {id:number, name:string, category:string, cents:number}
