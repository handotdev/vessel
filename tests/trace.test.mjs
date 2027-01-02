import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs, { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inspectTrace, traceLog } from '../packages/blessjs/src/trace.mjs'

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'vessel-trace-'))
  t.after(() => rmSync(directory, { recursive:true, force:true }))
  const log = traceLog(directory, 'current')
  return {
    directory, log, trace:target => inspectTrace(directory,'current',target),
    contents:() => readFileSync(join(directory,'requests.json'),'utf8')
  }
}

test('literal, encoded, query and parameter targets keep separate, anonymous observations', async t => {
  const { log, trace, contents } = fixture(t)
  const literal = { id:'index', pattern:'/albums' }
  const dynamic = { id:'detail', pattern:'/albums/[id]' }
  const samples = [
    [literal,'/albums'], [literal,'/albums?viewer=customer'], [literal,'/%61lbums'],
    [dynamic,'/albums/blue'], [dynamic,'/albums/red'], [dynamic,'/albums/red?token=secret']
  ]
  for (let pass=0;pass<2;pass++) {
    samples.forEach(([route,target],i) => {
      log.record(target,{ route:route.id, status:200+i, pass },route)
    })
    await log.flush()
    samples.forEach(([route,target],i) => {
      const row = trace(target)
      assert.deepEqual([row.route,row.status,row.pass],[route.id,200+i,pass])
      assert.equal(new Date(row.at).toISOString(),row.at)
    })
    assert.equal(trace('/albums?viewer=another'),null)
    assert.doesNotMatch(contents(), /albums|viewer|customer|token|secret|blue|red/)
  }
})

test('a late completion or disconnect cannot overwrite the newer trace for a literal route', async t => {
  const { log, trace, contents } = fixture(t)
  const route = { pattern:'/stream' }
  const old = log.record('/stream',{ status:200 },route)
  log.record('/stream',{ status:504 },route)
  log.complete(old,{ bodyBytes:4096 })
  log.interrupted(old)
  await log.flush()
  assert.equal(trace('/stream').status,504)
  assert.equal(trace('/stream').reply,undefined)
  assert.equal(trace('/stream').interrupted,undefined)
  for (let i=0;i<128;i++) {
    log.record('/stream?item='+i,{ status:200 },route)
    if (i===30) log.record('/stream',{ status:201 },route)
  }
  await log.flush()
  assert.equal(Object.keys(JSON.parse(contents()).entries).length,128)
  assert.equal(trace('/stream?item=0'),null)
  assert.equal(trace('/stream').status,201)
  assert.doesNotMatch(contents(), /stream|item/)
})

test('trace snapshots use asynchronous filesystem calls after startup', async t => {
  const { log, trace } = fixture(t)
  const sync = []
  for (const name of ['statSync','openSync','writeFileSync','renameSync']) {
    const original = fs[name]
    t.mock.method(fs, name, function (...args) {
      sync.push(name)
      return original.apply(this, args)
    })
  }
  syncBuiltinESMExports()
  try {
    log.record('/page', { status:200 })
    await log.flush()
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  assert.deepEqual(sync, [])
  assert.equal(trace('/page').status, 200)
})

test('one pending snapshot coalesces newer requests and a final flush waits for both', async t => {
  const { log, trace, directory } = fixture(t)
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  const move = fs.promises.rename
  let count = 0, concurrent = 0, peak = 0
  t.mock.method(fs.promises, 'rename', async (from, to) => {
    count++
    peak = Math.max(peak, ++concurrent)
    try {
      started.resolve(true)
      await release.promise
      await move(from, to)
    } finally { concurrent-- }
  })
  log.record('/page', { status:201 })
  const pending = log.flush()
  assert.ok(pending instanceof Promise)
  let drain
  try {
    assert.ok(await Promise.race([started.promise, pending.then(() => false)]))
    assert.equal(trace('/page'), null)
    for (let i=0;i<1000;i++) log.record('/page', { status:202, i })
    drain = log.flush()
    assert.equal(count, 1)
  } finally {
    release.resolve()
    await Promise.all([pending, drain])
  }
  assert.deepEqual([count, peak], [2, 1])
  assert.equal(trace('/page').i, 999)
  assert.deepEqual(fs.readdirSync(directory), ['requests.json'])
  assert.equal(fs.statSync(join(directory,'requests.json')).mode & 0o777, 0o600)
})

test('a failed publication leaves the previous snapshot readable and the next one can succeed', async t => {
  const { log, trace, directory } = fixture(t)
  log.record('/page', { status:200 })
  await log.flush()
  const move = fs.promises.rename
  let fail = true
  t.mock.method(fs.promises, 'rename', async (...args) => {
    if (fail) throw Error('unavailable volume')
    return move(...args)
  })
  log.record('/page', { status:201 })
  await log.flush()
  assert.equal(trace('/page').status, 200)
  assert.deepEqual(fs.readdirSync(directory), ['requests.json'])
  fail = false
  log.record('/page', { status:202 })
  await log.flush()
  assert.equal(trace('/page').status, 202)
  assert.deepEqual(fs.readdirSync(directory), ['requests.json'])
})

test('a build replacement during a write prevents publication of the stale snapshot', async t => {
  const { directory } = fixture(t)
  const manifest = join(directory,'manifest.json')
  fs.writeFileSync(manifest, 'old')
  const log = traceLog(directory,'old')
  const open = fs.promises.open
  let replaced = false
  t.mock.method(fs.promises, 'open', async (...args) => {
    const handle = await open(...args)
    fs.writeFileSync(manifest+'.next', 'new')
    fs.renameSync(manifest+'.next', manifest)
    replaced = true
    return handle
  })
  log.record('/page', { status:201 })
  await log.flush()
  assert.ok(replaced)
  assert.deepEqual(fs.readdirSync(directory), ['manifest.json'])
})

test('a pending diagnostic write leaves requests responsive and drains the final reply', { timeout:5000 }, async t => {
  const { startRuntime } = await import('../packages/blessjs/src/runtime.mjs')
  const { directory, trace } = fixture(t)
  fs.writeFileSync(join(directory,'health.mjs'), 'export function GET() { return Response.json({ok:true}) }')
  const manifest = {
    id:'current', assets:[],
    routes:[{ id:'health', kind:'api', pattern:'/health', server:['health.mjs'] }]
  }
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  const move = fs.promises.rename
  let count = 0
  t.mock.method(fs.promises, 'rename', async (from, to) => {
    count++
    started.resolve()
    await release.promise
    await move(from, to)
  })
  const runtime = startRuntime({ directory, manifest, engine:'node' })
  let closing
  try {
    runtime.server.listen(0,'127.0.0.1')
    await once(runtime.server, 'listening')
    const url = 'http://127.0.0.1:' + runtime.server.address().port + '/health?'
    const get = async key => {
      const response = await fetch(url + key)
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), {ok:true})
    }
    await get('first')
    await started.promise
    await Promise.all(['second','third','last'].map(get))
    assert.equal(count, 1)
    assert.equal(trace('/health?first'), null)
    closing = runtime.close()
  } finally {
    release.resolve()
    await (closing ?? runtime.close())
  }
  assert.equal(count, 2)
  for (const key of ['first','second','third','last']) assert.equal(trace('/health?'+key)?.status, 200)
})

test('exclusive trace creation never removes a file owned by a different writer', async t => {
  const { log, directory, trace } = fixture(t)
  const open = fs.promises.open
  let temporary
  t.mock.method(fs.promises, 'open', async (path, ...args) => {
    temporary = path
    fs.writeFileSync(path, 'other writer', { flag:'wx' })
    return open(path, ...args)
  })
  log.record('/page', { status:201 })
  await log.flush()
  assert.equal(trace('/page'), null)
  assert.equal(readFileSync(temporary,'utf8'), 'other writer')
  assert.deepEqual(fs.readdirSync(directory), [temporary.slice(directory.length+1)])
})

test('a stuck diagnostic volume cannot indefinitely delay shutdown', { timeout:2000 }, async t => {
  const { log, trace } = fixture(t)
  const release = Promise.withResolvers()
  const move = fs.promises.rename
  t.mock.method(fs.promises, 'rename', async (...args) => {
    await release.promise
    await move(...args)
  })
  log.record('/page', { status:204 })
  const writing = log.flush()
  try {
    await log.drain(15)
    assert.equal(trace('/page'), null)
  } finally {
    release.resolve()
    await writing
  }
  assert.equal(trace('/page').status, 204)
})

test('an older dev build cannot replace a newer trace with its pending rename or a late reply', { timeout:3000 }, async t => {
  const { directory, log, contents } = fixture(t)
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  const move = fs.promises.rename
  let writes = 0
  t.mock.method(fs.promises, 'rename', async (...args) => {
    if (++writes === 1) {
      started.resolve()
      await release.promise
    }
    await move(...args)
  })
  const old = log.record('/page', { status:201 })
  const first = log.flush()
  let second, timer
  try {
    await started.promise
    const next = traceLog(directory, 'next', log)
    next.record('/page', { status:202 })
    second = next.flush()
    // Leave the older rename open while a newer save could overtake it.
    await Promise.race([second, new Promise(resolve => { timer = setTimeout(resolve, 100) })])
    assert.equal(writes, 1)
  } finally {
    clearTimeout(timer)
    release.resolve()
    await Promise.all([first, second])
  }
  log.complete(old, { status:201 })
  await log.flush()
  assert.equal(writes, 2)
  assert.equal(JSON.parse(contents()).build, 'next')
  assert.equal(inspectTrace(directory, 'next', '/page').status, 202)
})
