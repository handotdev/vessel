import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { development } from '../packages/blessjs/src/dev.mjs'
import { eventually, root, text } from './support.mjs'

// Count live directory streams independently of host I/O speed.
// On macOS closing each FSEvents stream can restart all the other streams.
async function exercise(silent) {
  const parent = join(root,'.work')
  fs.mkdirSync(parent,{recursive:true})
  const workspace = fs.mkdtempSync(join(parent,'dev-watch-'))
  const app = join(workspace,'site')
  const put = (name,content) => fs.writeFileSync(join(app,name),content)
  const page = (silent ? 'import "../../shared/theme.css"\n' : '') +
    'export default function Page() { return <p>Record</p> }'
  const original = fs.watch
  const directories = [], open = new Set()
  const active = () => process.getActiveResourcesInfo()
    .filter(name=>['FSEventWrap','FSWatcher','StatWatcher'].includes(name)).length
  const baseline = active()
  let dispose, routes, client, directoryEvent, stream
  const builds = []
  try {
    for (const dir of ['app','components','lib','public','.bless/dev','node_modules','dist','coverage'])
      fs.mkdirSync(join(app,dir),{recursive:true})
    put('tsconfig.json',text(join(root,'tests/fixture/tsconfig.json')))
    put('app/page.tsx',page)
    if (silent) {
      fs.mkdirSync(join(workspace,'shared'))
      fs.mkdirSync(join(workspace,'pending'))
      put('../pending/page.tsx','export default () => <p>Legacy</p>')
      put('../shared/theme.css','p { color: red }')
    }
    fs.watch = (path,...args) => {
      // The real watch stays open. Suppress just the directory callbacks
      // to reproduce a silent FSEvents stream on a healthy Mac.
      if (silent && fs.statSync(path).isDirectory()) {
        directoryEvent = args[args.length-1]
        args[args.length-1] = ()=>{}
      }
      if (silent === 'exhausted') {
        if (fs.statSync(path).isDirectory()) directories.push([relative(app,path),!!args[0]?.recursive])
        throw Object.assign(Error('limit'),{code:'EMFILE'})
      }
      const watcher = original(path,...args)
      if (fs.statSync(path).isDirectory()) {
        stream = watcher
        directories.push([relative(app,path),!!args[0]?.recursive])
      }
      open.add(watcher)
      // A native EMFILE can tear down the handle without emitting close.
      // Require both a close call and release of the underlying resource.
      const close = watcher.close.bind(watcher)
      watcher.close = () => {
        const result = close()
        open.delete(watcher)
        return result
      }
      return watcher
    }
    syncBuiltinESMExports()
    dispose = await development(app,join(app,'.bless/dev'),(manifest,changes)=>{
      client = changes
      routes = manifest.routes.map(route=>route.file)
      builds.push(routes)
    })
    assert.deepEqual(routes,['app/page.tsx'])
    if (process.platform==='darwin') assert.deepEqual(directories,[['',true]])
    if (silent) await client.ensure('app/page.tsx')
    // Some streams emit setup noise while omitting later changes.
    if (silent === 'partial') {
      directoryEvent('rename','.bless/dev/current')
      // Moved files can be older than the server. Nested output names
      // are real URL segments even if that name is ignored at the root.
      fs.renameSync(join(workspace,'pending'),join(app,'app/dist'))
      await eventually(()=>routes.includes('app/dist/page.tsx'))
      fs.rmSync(join(app,'app/dist'),{recursive:true})
      await eventually(()=>routes.length===1)
    }
    if (silent === 'error')
      stream.emit('error',Object.assign(Error('too many files'),{code:'EMFILE'}))
    const cursor = builds.length
    fs.mkdirSync(join(app,'app/new'))
    put('app/new/page.tsx','export default function NewPage() { return <p>New</p> }')
    if (silent === true) {
      // A direct edit can beat the first scan. It must see a route added
      // in that same save, even with the directory stream disabled.
      put('app/page.tsx',page.replace('Record','Updated'))
      await eventually(()=>builds.length>cursor)
      assert.ok(builds[cursor].includes('app/new/page.tsx'),'First refresh missed a new route')
    }
    await eventually(()=>routes.includes('app/new/page.tsx'))
    fs.renameSync(join(app,'app/new'),join(app,'app/moved'))
    await eventually(()=>routes.includes('app/moved/page.tsx') && !routes.includes('app/new/page.tsx'))
    fs.rmSync(join(app,'app/moved'),{recursive:true})
    await eventually(()=>routes.length===1)
    assert.deepEqual(routes,['app/page.tsx'])
    if (silent === 'exhausted') {
      // A file content edit leaves the directory timestamp unchanged.
      const before = builds.length
      put('app/page.tsx',page.replace('Record','Changed'))
      await eventually(()=>builds.length>before)
    }
    if (silent) {
      fs.rmSync(join(workspace,'shared/theme.css'))
      await eventually(()=>client.error)
      put('../shared/theme.css','p { color: green }')
      await eventually(()=>!client.error)
    }
    await dispose()
    dispose = undefined
    await eventually(()=>open.size===0 && active()<=baseline)
  } finally {
    fs.watch = original
    syncBuiltinESMExports()
    await dispose?.()
    fs.rmSync(workspace,{recursive:true,force:true})
  }
}

test('dev discovers nested routes and releases every watch',()=>exercise(false))
test('macOS still discovers new routes without directory notifications',
  {skip:process.platform!=='darwin'},()=>exercise(true))

test('macOS still discovers a rename after the stream stops reporting changes',
  {skip:process.platform!=='darwin'},()=>exercise('partial'))

test('macOS recovers when the directory stream reports EMFILE',
  {skip:process.platform!=='darwin'},()=>exercise('error'))

test('macOS detects content edits even when no native watches can open',
  {skip:process.platform!=='darwin'},()=>exercise('exhausted'))
