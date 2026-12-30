import { existsSync, watch, watchFile, unwatchFile, readdirSync, lstatSync } from 'node:fs'
import { readdir, lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { compiler, diagnostic } from './build.mjs'
import { buildHint, buildIssues, recoverableBuild } from './dev-issues.mjs'
import { json } from './responses.mjs'

// macOS batches directory events. Keep low-latency watches on a bounded
// set of active inputs too. Directory watchers still handle discovery.
function inputWatches(root, schedule, start) {
  const files = new Map()
  const folders = new Map()
  const edited = new Set()
  function remove(file) {
    files.get(file)?.watcher?.close()
    files.delete(file)
    edited.delete(file)
  }
  function stat(file) {
    try { return lstatSync(join(root, file), { bigint: true }) } catch {}
  }
  function version(info) { return [info.ino, info.ctimeNs, info.mtimeNs, info.size].join(':') }
  function duplicate(file) {
    let entry = files.get(file)
    if (!entry && !start) return false
    const info = stat(file)
    // FSEvents can deliver a checkout's creation batch after the first
    // render. An unchanged entry older than the initial build has already
    // been read. Never suppress missing files or inode replacements.
    if (start && info && (!entry || entry.inode === info.ino) &&
        info.ctimeNs < start && info.mtimeNs < start) return true
    if (!entry) return false
    if (!info?.isFile()) {
      if (!entry.watcher) return true
      remove(file)
      // Keep the name while a missing input prevents a successful build.
      // Recreating it must attach a watcher and record the version in the
      // same event, before another folder notification can race a refresh.
      files.set(file, {})
      return false
    }
    if (info.ino !== entry.inode) {
      // Atomic saves replace the inode. Reattach before rebuilding and
      // coalesce the later directory event for the same version.
      remove(file)
      entry = install(file, info)
      if (!entry) return false
    }
    const next = version(info)
    if (entry.last === next) return true
    entry.last = next
    edited.add(file)
    return false
  }
  function install(file, info) {
    if (!info?.isFile()) return
    try {
      const watcher = watch(join(root, file), event => {
        if (files.get(file)?.watcher === watcher && !duplicate(file)) schedule(event !== 'change')
      })
      watcher.on('error', () => { if (files.get(file)?.watcher === watcher) remove(file) })
      const entry = { watcher, inode:info.ino }
      files.set(file, entry)
      return entry
    } catch { /* Directory watching remains active. */ }
  }
  function detach(folder) {
    folders.get(folder)?.watcher.close()
    folders.delete(folder)
  }
  function watchSiblings(shared) {
    // Sibling inputs are outside the root stream. Follow just those names,
    // including a file removed while a failed build still depends on it.
    const names = new Set()
    for (const group of shared.values()) for (const file of group) names.add(file)
    for (const file of folders.keys()) if (!names.has(file)) detach(file)
    for (const file of names) {
      if (folders.has(file)) continue
      const path = join(root, file)
      const change = () => {
        if (folders.get(file)?.change === change && !duplicate(file)) schedule(false)
      }
      watchFile(path, { persistent: false, interval: 400 }, change)
      folders.set(file, { change, watcher: { close: () => unwatchFile(path, change) } })
    }
  }
  return {
    ready(waitForWrite = true) {
      // A file watch can see the truncation of an ordinary editor write.
      // Capture the version about to be read, before the builder starts.
      // An edit during compilation still schedules a follow-up build.
      for (const file of edited) {
        const entry = files.get(file)
        const info = stat(file)
        if (info?.ino !== entry.inode) continue
        if (waitForWrite && info.size === 0n) return false
        entry.last = version(info)
      }
      edited.clear()
      return true
    },
    sync({direct, shared}) {
      for (const file of files.keys()) if (!direct.has(file)) remove(file)
      for (const file of direct) if (!files.get(file)?.watcher) install(file, stat(file))
      if (start) return watchSiblings(shared)
      for (const folder of folders.keys()) if (!shared.has(folder)) detach(folder)
      for (const [folder, inputs] of shared) {
        if (folders.has(folder)) { folders.get(folder).inputs = inputs; continue }
        const watcher = watch(join(root,folder), (event, name) => {
          const entry = folders.get(folder)
          if (entry?.watcher !== watcher) return
          if (!name) return schedule(false)
          const file = join(folder,name)
          if (entry.inputs.has(file) && !duplicate(file)) schedule(false)
        })
        watcher.on('error', () => {
          if (folders.get(folder)?.watcher === watcher) { detach(folder); schedule(false) }
        })
        folders.set(folder,{watcher,inputs})
      }
    },
    duplicate,
    scanned(at) { start = at },
    close() {
      for (const file of files.keys()) remove(file)
      for (const folder of folders.keys()) detach(folder)
    }
  }
}

function notifications() {
  const waiting = new Set()
  let previous
  const hints = new Map()
  const changes = {
    id: '', error: '', issues: [], closed: false,
    notify(id, issues = [], manifest) {
      previous = changes.id
      hints.clear()
      // The old prediction map remains valid on a plain edit, but its
      // module hashes no longer do. Only offer new URLs on that exact
      // transition. A structural change or missing generation falls back.
      if (manifest) for (const route of manifest.routes)
        if (route.browser) hints.set(route.id, { id:route.id, modules:route.browser.modules })
      changes.id = id
      changes.error = issues.length ? buildHint(issues[0]) : ''
      changes.issues = issues
      for (const reply of [...waiting]) reply()
    },
    poll(req, res) {
      const params = new URL(req.url, 'http://localhost').searchParams
      const since = params.get('since')
      let timer
      function remove() {
        clearTimeout(timer)
        waiting.delete(reply)
      }
      function reply() {
        remove()
        const hint = since === previous ? hints.get(params.get('route')) : undefined
        json(req, res, 200, { id: changes.id, error: changes.error, issues: changes.issues, closed: changes.closed, hint })
      }
      if (changes.closed || since !== changes.id) return reply()
      timer = setTimeout(reply, 4000)
      waiting.add(reply)
      res.once('close', remove)
    },
    close() { changes.closed = true; for (const reply of [...waiting]) reply() }
  }
  return changes
}

const included = (name, top = true) => !name.startsWith('.') && name !== 'node_modules' &&
  (!top || (name !== 'dist' && name !== 'coverage'))
const ignored = file => /\.tsbuildinfo$|\.sqlite(?:-.+)?$/.test(file)

// A file watch cannot discover a new name. On macOS a directory stream
// may deliver setup events, then go silent. Check directory timestamps in
// the background. Only read changed directories, or look for inputs while
// recovering from a failed build. Never follow a directory symlink.
function recoverDiscovery(root, started, known, retryFiles, notify) {
  let timer, stopped = false, previous
  async function visit(dir, next, retry) {
    if (stopped) return
    const path = join(root, dir)
    let info, entries
    const old = previous?.get(dir)
    try {
      info = await lstat(path, { bigint: true })
      if (!info.isDirectory() || stopped) return
      if (!retry && old?.ino === info.ino && old.mtimeNs === info.mtimeNs && old.ctimeNs === info.ctimeNs) {
        next.set(dir, old)
        for (const folder of old.folders) await visit(folder, next, retry)
        return
      }
      entries = await readdir(path, {withFileTypes:true})
    } catch { return }
    const folders = [], files = new Map()
    next.set(dir, { ino:info.ino, mtimeNs:info.mtimeNs, ctimeNs:info.ctimeNs, folders, files })
    for (const entry of entries) {
      if (stopped) return
      if (!included(entry.name, !dir) || ignored(entry.name)) continue
      const file = join(dir, entry.name)
      if (entry.isDirectory()) {
        folders.push(file)
        await visit(file, next, retry)
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        let stamp
        try { stamp = await lstat(join(root, file), {bigint:true}) }
        catch { continue }
        if (stopped) return
        files.set(file, stamp.ctimeNs)
        if (!previous && stamp.ctimeNs < started && stamp.mtimeNs < started && !routeName(file)) continue
        if (old?.files.get(file) !== stamp.ctimeNs) notify('rename', file)
      }
    }
  }
  async function check() {
    const next = new Map()
    await visit('', next, retryFiles())
    if (stopped) return
    for (const [dir, info] of previous ?? []) {
      const now = next.get(dir)
      if (now === info) continue
      for (const file of info.files.keys()) if (!now?.files.has(file)) notify('rename', file)
    }
    if (!previous) for (const file of known)
      if (!next.get(dirname(file))?.files.has(file)) notify('rename', file)
    previous = next
    timer = setTimeout(check, 750).unref()
  }
  timer = setTimeout(check, 750).unref()
  return () => { stopped = true; clearTimeout(timer) }
}

const routeName = path => /^app\/(?:[^/]+\/)*(?:(?:page|layout)\.tsx|route\.ts)$|^app\/(?:404|error)\.tsx$/.test(path)

export async function development(root, directory, onBuild) {
  const tree = process.platform === 'darwin'
  const started = tree ? BigInt(Date.now()) * 1000000n : 0n
  let stopRecovery, receiving = false, lost = false
  const builder = compiler(root, directory, true)
  const changes = notifications()
  const watchers = new Map()
  const inputs = inputWatches(root, schedule, started)
  const active = new Set()
  const known = new Set()
  let rootInputs
  function remember(manifest) {
    rootInputs = manifest.memory.rootInputs
    inputs.sync(manifest.memory)
    known.clear()
    for (const route of manifest.routes) {
      known.add(route.file)
      for (const layout of route.layouts) known.add(layout)
    }
    for (const file of active) if (!known.has(file)) active.delete(file)
  }
  let scan = false
  let timer, immediate, building, pending = false, dirty = false, closed = false
  function unschedule() {
    clearTimeout(timer)
    clearImmediate(immediate)
  }
  function report(error) {
    const message = diagnostic(error)
    console.error(`  ${message}`)
    return buildIssues(error, known)
  }
  async function compile() {
    do {
      // Merge simultaneous cold visits. File saves use the watcher debounce.
      if (!dirty) await new Promise(resolve=>setImmediate(resolve))
      if (!inputs.ready()) {
        // A busy editor may pause between truncating and writing. Only
        // defer while a changed input is empty. After 94 ms of scheduled
        // delays, treat a persistently empty file as a deliberate edit.
        for (const delay of [2, 4, 8, 16, 32, 32]) {
          await new Promise(resolve=>setTimeout(resolve, delay))
          if (closed) return
          if (inputs.ready()) break
        }
        inputs.ready(false)
      }
      if (closed) return
      const refresh = dirty || !!changes.error
      // A direct edit can arrive before discovery of a new route saved
      // alongside it. Until the directory stream answers, refresh both.
      const inspect = scan || !!changes.error || (dirty && tree && !receiving)
      const startedScan = inspect && started ? BigInt(Date.now()) * 1000000n : 0n
      scan = false
      dirty = false
      pending = false
      const start = performance.now()
      try {
        const next = await builder.run(active,inspect)
        if (closed) return
        await onBuild(next, changes, !refresh)
        remember(next)
        // Ignore late copies of changes already visible at the start of
        // a successful scan. Keep edits made during the build deliverable.
        if (startedScan) inputs.scanned(startedScan)
        if (refresh) {
          changes.notify(next.id, [], inspect ? undefined : next)
          console.log(`  Updated in ${Math.round(performance.now() - start)} ms`)
        }
      } catch (error) {
        changes.notify(Date.now().toString(16), report(error))
      }
    } while (pending && !closed)
  }
  function launch() {
    if (!building) building = compile().finally(()=>{building=undefined})
    return building
  }
  changes.ensure = file=>{
    if (closed) return
    if (!active.has(file)) { active.add(file); pending = true }
    unschedule()
    return launch()
  }
  function schedule(structural = true) {
    if (closed) return
    scan ||= structural
    dirty = true
    if (building) { pending = true; return }
    unschedule()
    // Coalesce ordinary writes in the same turn. Keep the longer delay
    // for structural edits and recovery. ready() still guards truncation.
    if (scan || changes.error) timer = setTimeout(launch, 8)
    else immediate = setImmediate(launch)
  }
  function changed(name, event, file) {
    if (file && (file.startsWith('.') || ignored(file))) return
    const path = file && join(name,file)
    // A directory rename preserves timestamps on the files inside it.
    if (tree && path && routeName(path) && !known.has(path)) return schedule()
    if (path && inputs.duplicate(path)) return
    // Only a plain edit to an existing source file can reuse discovery.
    // Route creation, renames, removals, links, public assets, directory
    // events and unknown events recheck the entire tree.
    if (!file || event!=='change' || name==='public') return schedule()
    if (name==='app' && /\/(?:(?:page|layout|404|error)\.tsx|route\.ts)$/.test(path) && !known.has(path)) return schedule()
    try { schedule(!lstatSync(join(root,path)).isFile()) }
    catch { schedule() }
  }
  // Closing a directory stream on macOS can synchronously restart the other
  // FSEvents streams. Use one tree for discovery and retain the fast watches
  // on active files. Other platforms still avoid walking node_modules.
  function attach() {
    if (tree) return
    const dirs = new Set(readdirSync(root, { withFileTypes: true }).filter(d =>
      d.isDirectory() && included(d.name)).map(d => d.name))
    for (const [name, watcher] of watchers) if (name && !dirs.has(name)) {
      watcher.close()
      watchers.delete(name)
    }
    for (const name of dirs) {
      if (watchers.has(name) || !existsSync(join(root, name))) continue
      watchers.set(name, watch(join(root, name), { recursive: true }, (event, file) => changed(name, event, file)))
    }
  }
  function onRoot(event, file) {
    if (closed) return
    if (!file) { attach(); return schedule() }
    const slash = file.indexOf('/')
    if (slash !== -1) {
      const name = file.slice(0, slash)
      if (tree && included(name)) changed(name, event, file.slice(slash + 1))
      return
    }
    if (file.endsWith('.tsbuildinfo')) return
    if (inputs.duplicate(file)) return
    if (event === 'rename') attach()
    if (file === 'vessel.config.json' || rootInputs.has(file)) return schedule(false)
    if (file.startsWith('.')) return
    // An unresolved or malformed new input is absent from the last good
    // graph. Retry on creation and correction, but never watch output logs.
    if ((changes.error && (event === 'rename' || /\.(?:css|json|txt)$/.test(file))) ||
        /^(app|lib|public|components)$|\.[cm]?[jt]sx?$|^tsconfig\.json$/.test(file)) schedule()
  }
  function lostStream(error) {
    if (closed || lost) return
    lost = true
    receiving = false
    watchers.get('')?.close()
    watchers.delete('')
    console.warn('  Directory watch failed (' + error.code + '). Checking files for changes.')
  }
  function closeWatchers() {
    closed = true
    stopRecovery?.()
    unschedule()
    for (const watcher of watchers.values()) watcher.close()
    inputs.close()
    changes.close()
  }
  try {
    let initial, failure
    try {
      initial = await builder.run(active)
    } catch (error) {
      if (!recoverableBuild(error)) throw error
      initial = builder.fallback()
      failure = error
    }
    remember(initial)
    changes.notify(initial.id, failure && report(failure))
    await onBuild(initial, changes)
    attach()
    if (tree) {
      stopRecovery = recoverDiscovery(root, started, known, () => lost || !!changes.error, onRoot)
      try {
        const stream = watch(root, { recursive: true }, (event, file) => {
          if (file?.startsWith('app/')) receiving = true
          onRoot(event, file)
        })
        watchers.set('', stream)
        stream.on('error', lostStream)
      } catch (error) {
        if (!['EMFILE','ENFILE','ENOSPC'].includes(error.code)) throw error
        lostStream(error)
      }
    } else watchers.set('', watch(root, { recursive: false }, onRoot))
  } catch (error) {
    closeWatchers()
    await builder.dispose()
    throw error
  }
  return async () => {
    closeWatchers()
    await building
    await builder.dispose()
  }
}
