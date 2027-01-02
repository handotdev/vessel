// Keep the published performance fixture intact. Build a second app with its
// original twelve records, artwork, persistent layout, filtering and navigation.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = import.meta.dirname
const shop = join(here,'../shop')
const read = file => readFileSync(file,'utf8')

export function createShop(dir,{sdk='blessjs',actions=true,reserve=actions}={}) {
  if (!['blessjs','vessel-react'].includes(sdk)) throw Error('Unknown SDK.')
  if (reserve&&!actions) throw Error('Preassigned shelves require the action shop.')
  if (existsSync(dir)) throw Error('Choose a new directory for the record shop.')
  mkdirSync(dir,{recursive:true})
  for (const name of ['tsconfig.json','public','lib','app'])
    cpSync(join(shop,name),join(dir,name),{recursive:true,filter:path=>!actions || path!==join(shop,'app/api')})

  function update(file, edits=[], source=join(shop,file)) {
    let code=read(source)
    for (const [before,after] of edits) {
      if (code.split(before).length!==2) throw Error('Review the shop example in '+file)
      code=code.replace(before,()=>after)
    }
    const path=join(dir,file)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,code.replaceAll('from "blessjs"', 'from "'+sdk+'"'))
  }
  const record='app/records/[slug]/page.tsx'
  for (const file of ['app/shelf.tsx','app/slow/page.tsx','app/broken/page.tsx']) update(file)
  if (!actions) {
    for (const file of ['app/layout.tsx','app/page.tsx','app/saved/page.tsx',record]) update(file)
    return
  }
  update('app/picks.tsx',[],join(here,'picks.tsx'))
  update('lib/change.server.ts',[],join(here,'change.server.ts'))
  update('app/layout.tsx',[
    ['import type { ReactNode }','import type { ReactElement }'],
    ['ReactNode','ReactElement<{ data?: { initial?: string[] }, actionData?: { error: string } }>'],
    ['<ShelfProvider>','<ShelfProvider page={children.props}>'],
    ['      <noscript><p className="frame">You can browse and search here. Enable JavaScript to edit saved picks.</p></noscript>\n','']
  ])
  const cache='export const cache = { seconds: 60 } as const'
  const handler=base=>'export { changePick as action } from "'+base+'lib/change.server"'
  update('app/page.tsx',[
    [cache,handler('../')],
    ['import { listRecords }','import { listRecords, readPicks }'],
    ['records: listRecords(),','records: listRecords(),\n    initial: readPicks(request),']
  ])
  update(record,[
    [cache,handler('../../../')],
    ['import { findRecord }','import { findRecord, readPicks }'],
    ['load({ params }','load({ params, request }'],
    ['return record','return { ...record, initial: readPicks(request) }']
  ])
  update('app/saved/page.tsx',[
    ['export async function load',handler('../../')+'\n\nexport async function load']
  ])
  if (reserve) {
    // Only change server code. Keep the original form, React tree and
    // benchmark variant intact. Existing session and pick rows stay valid.
    const catalog='lib/catalog.server.ts'
    const original=read(join(shop,catalog))
    const boundary=original.indexOf('function picks(')
    if (boundary<0) throw Error('Review the shop session helpers.')
    update(catalog,[
      ['import { randomBytes } from "node:crypto"','import { enableWal, writerWaitMs } from "./writer.server"'],
      [original.slice(boundary),'export { db, lifetime, token }\n'],
      ['runoutDB?: DatabaseSync','runoutDB?: DatabaseSync, opening?: Promise<DatabaseSync>'],
      ['if (scope.runoutDB) return scope.runoutDB',`if (scope.runoutDB?.isOpen) return scope.runoutDB
  return scope.opening ??= open().finally(() => { delete scope.opening })
}

async function open() {`],
      ['    sql.exec("PRAGMA journal_mode = WAL")',`    await enableWal(sql)
    sql.exec("PRAGMA foreign_keys = ON")`],
      ...['listRecords','findRecord','changeTitle'].map(name=>
        ['export function '+name+'(', 'export async function '+name+'(']),
      ...['SELECT album FROM releases ORDER','SELECT album FROM releases WHERE','UPDATE releases SET'].map(start=>
        ['db().prepare("'+start,'(await db()).prepare("'+start]),
      ['  } catch (error) {\n    sql.close()',`    sql.exec(\`
      CREATE TABLE IF NOT EXISTS pending_shelves (id TEXT PRIMARY KEY, expires INTEGER NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS pending_expiry ON pending_shelves(expires);
      CREATE TABLE IF NOT EXISTS first_saves (
        session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        slug TEXT NOT NULL REFERENCES releases(slug)
      ) STRICT;
    \`)
    sql.exec("PRAGMA busy_timeout = " + writerWaitMs)
  } catch (error) {
    sql.close()`]
    ])
    update('lib/writer.server.ts',[],join(here,'writer.server.ts'))
    update('lib/reserved.server.ts',[],join(here,'reserved.server.ts'))
    update('app/shelf.tsx',[['ReturnType<typeof listRecords>','Awaited<ReturnType<typeof listRecords>>']])
    update('lib/change.server.ts',[
      ['import { findRecord, setPick } from "./catalog.server"','import { findRecord } from "./catalog.server"\nimport { setPick } from "./reserved.server"'],
      ['export function changePick','export async function changePick'],
      ['!findRecord(slugs[0])','!(await findRecord(slugs[0]))'],
      ['  setPick(request,','  await setPick(request,'],
      ['params, headers','params'],['"save", headers)','"save")']
    ],join(here,'change.server.ts'))
    for (const [file,base] of [['app/page.tsx','../'],[record,'../../../'],['app/saved/page.tsx','../../']]) {
      update(file,[
        [', readPicks } from "'+base+'lib/catalog.server"', ' } from "'+base+'lib/catalog.server"\nimport { readPicks } from "'+base+'lib/reserved.server"'],
        ['initial: readPicks(request)','initial: await readPicks(request, headers)'],
        file===record?['= findRecord(params.slug)','= await findRecord(params.slug)']:['records: listRecords()','records: await listRecords()'],
        ...(file==='app/saved/page.tsx'?[]:[['request }: LoadContext','request, headers }: LoadContext']])
      ],join(dir,file))
    }
  }
  update('app/shop.css',[
    ['.save, .view-buttons, .search button[type=button], .search kbd, .counter, .genre-picker',
      '.view-buttons, .search button[type=button], .search kbd, .genre-picker'],
    ['.heart { position:', '.pick { display: contents; }\n.pick[aria-busy=true] button { cursor: progress; }\n.heart { position:']
  ])
  writeFileSync(join(dir,'vessel.config.json'),JSON.stringify({maxInitialJsBytes:100000},null,2)+'\n')
}

if (fileURLToPath(import.meta.url)===process.argv[1]) {
  const dir=resolve(process.argv[2] ?? '.work/action-shop')
  createShop(dir)
  console.log('Created the shop in '+dir)
}
