// Only the disposable npm smoke app contains these routes. Exercise each
// production transport with the same traffic and the same loader policy.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// The trusted origin is a deployment setting. The actual server listens on
// a local HTTP port, and the public setting takes precedence over legacy apps.
export const deployment = { VESSEL_ORIGIN: 'https://Records.example:8443/', BLESS_ORIGIN: 'https://legacy.example' }

function route(app, path, contents) {
  const dir = join(app, 'app', path)
  mkdirSync(dir)
  writeFileSync(join(dir, path === 'profile' ? 'page.tsx' : 'route.ts'), contents)
}

export function addProfile(app, sdk) {
  route(app, 'profile', `
    "use client"
    import type { LoadContext, PageProps } from "${sdk}"
    export const cache = { seconds: 60 } as const
    export function load({ request, headers }: LoadContext) {
      if (!(request instanceof Request) || !['GET', 'HEAD'].includes(request.method)) throw Error('Expected a Web Request')
      if (request.method === 'HEAD') headers.set('X-Profile-Method', request.method)
      const visitor = request.headers.get('cookie') ?? request.headers.get('authorization') ?? 'guest'
      if (visitor !== 'guest') headers.set('CDN-Cache-Control', 'public')
      return {
        visitor, title: '<Field & Stone>', url: request.url, host: request.headers.get('host'),
        details: request.url.includes('view=full') ? 'Café '.repeat(25000) :
          request.url.includes('view=orders') ? Array.from({length:512}, (_, id) =>
            ({ id, visitor, title:'Limited edition record with illustrated sleeve' })) : '',
        mode: import.meta.env.MODE, dev: import.meta.env.DEV, prod: import.meta.env.PROD,
        trace: request.headers.get('traceparent'), cloud: request.headers.get('x-cloud-trace-context'),
        proxy: ['x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'x-real-ip'].some(k => request.headers.has(k))
      }
    }
    export default function Profile({ data }: PageProps<typeof load>) {
      return <h1>{data.title}</h1>
    }
  `)
}

export async function checkProfile(url) {
  async function read(visitor, credentials) {
    const response = await fetch(url + '/profile?view=sample', {
      headers: { ...credentials, 'x-forwarded-host': 'edge.example', 'x-forwarded-proto': 'http',
        traceparent:'trace', 'x-cloud-trace-context':'context',
        forwarded: 'host=edge.example', 'x-real-ip': '192.0.2.1' }, signal: AbortSignal.timeout(8000)
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.equal(response.headers.has('cdn-cache-control'), false)
    const html = await response.text()
    assert.ok(html.includes('&lt;Field &amp; Stone&gt;'))
    const state = html.match(/<script id="__bless" type="application\/json">([^<]*)<\/script>/)?.[1]
    assert.ok(state && !state.includes('&'))
    // Public cached loaders deliberately receive a headerless request. The URL
    // is canonical for both public and private requests.
    assert.deepEqual(JSON.parse(state).data, {
      visitor, title: '<Field & Stone>', url: 'https://records.example:8443/profile?view=sample', details: '',
      mode: 'production', dev: false, prod: true,
      trace: credentials ? 'trace' : null, cloud: credentials ? 'context' : null,
      host: credentials ? 'records.example:8443' : null, proxy: false
    })
  }
  await read('guest')
  await Promise.all([read('visitor=Ada', { cookie: 'visitor=Ada' }), read('Lin', { authorization: 'Lin' })])
  await read('guest')
}

export async function checkNavigations(url) {
  // Exercise large record arrays on one URL with mixed credentials. Each
  // row must belong to the client who requested it.
  await Promise.all(Array.from({ length: 48 }, async (_, i) => {
    const visitor = i % 2 ? 'visitor=' + i : 'Bearer visitor-' + i
    const credentials = i % 2 ? { cookie: visitor } : { authorization: visitor }
    const response = await fetch(url + '/profile?view=orders', {
      headers: { accept:'application/vnd.vessel+json', 'accept-encoding':'gzip', ...credentials },
      signal: AbortSignal.timeout(8000)
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('x-bless-cache'), 'bypass')
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.equal(response.headers.has('cdn-cache-control'), false)
    assert.equal(response.headers.get('content-encoding'), 'gzip')
    const { data } = await response.json()
    assert.equal(data.visitor, visitor)
    assert.deepEqual(data.details, Array.from({ length: 512 }, (_, id) =>
      ({ id, visitor, title:'Limited edition record with illustrated sleeve' })))
  }))
  const path = '/profile?view=full'
  async function navigate(encoding, decision, credentials = {}) {
    const response = await fetch(url + path, {
      headers: { accept: 'application/vnd.vessel+json', 'accept-encoding': encoding, ...credentials },
      signal: AbortSignal.timeout(8000)
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('x-bless-cache'), decision)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.equal(response.headers.has('cdn-cache-control'), false)
    assert.equal(response.headers.get('content-encoding'), encoding === 'gzip' ? 'gzip' : null)
    assert.match(response.headers.get('vary'), /Accept-Encoding/i)
    const { data } = await response.json()
    assert.equal(data.details, 'Café '.repeat(25000))
    assert.equal(data.url, 'https://records.example:8443' + path)
    assert.equal(data.visitor, credentials.cookie ?? credentials.authorization ?? 'guest')
    return data
  }
  const first = await navigate('gzip', 'miss', { traceparent: 'trace' })
  assert.deepEqual(await navigate('identity', 'hit', { 'x-cloud-trace-context': 'context' }), first)
  // Interleave public hits and large per-visitor responses on the same URL.
  // Each response must preserve its own identity and negotiated encoding.
  await Promise.all([
    ...Array.from({ length: 12 }, (_, i) => navigate('gzip', 'bypass', { cookie: 'visitor=' + i })),
    navigate('gzip', 'hit'),
    navigate('identity', 'bypass', { cookie: 'visitor=Ada' }),
    navigate('gzip', 'bypass', { authorization: 'Lin' }),
    navigate('gzip', 'bypass', { 'cache-control': 'no-cache' })
  ])
  const head = await fetch(url + path, {
    method: 'HEAD', headers: { 'accept-encoding': 'gzip' }, signal: AbortSignal.timeout(8000)
  })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('x-bless-cache'), 'bypass')
  assert.equal(head.headers.get('x-profile-method'), 'HEAD')
  assert.equal(head.headers.get('content-encoding'), 'gzip')
  assert.ok(Number(head.headers.get('content-length')) > 0)
  assert.equal(await head.text(), '')
  for (const encoding of ['identity', 'gzip;q=0', 'gzip'])
    assert.deepEqual(await navigate(encoding, 'hit'), first)
  const html = await fetch(url + path)
  assert.equal(html.headers.get('x-bless-cache'), 'hit')
  assert.match(await html.text(), /<h1>&lt;Field &amp; Stone&gt;<\/h1>/)
  await navigate('gzip', 'hit')
  return path
}

// Check capabilities in the shipped executable, never the runner's own SQLite.
export function addDatabaseCheck(app) {
  route(app, 'capabilities', `
    import { DatabaseSync } from 'node:sqlite'
    export function GET() {
      const db = new DatabaseSync('capabilities.sqlite')
      try {
        const cols = db.prepare(\`
          SELECT 1 AS label, 2 AS label, 'own' AS "__proto__", NULL AS constructor,
            3 AS "7", char(65,0,66) AS "café", 1.25 AS price, x'00FF' AS art,
            x'' AS empty, 9007199254740991 AS hi, -9007199254740991 AS lo
        \`)
        const row = cols.get()!
        const bytes = row.art
        if (Object.getPrototypeOf(row) !== null || row.label !== 2 || row['__proto__'] !== 'own' ||
            row.constructor !== null || row['7'] !== 3 || row['café'] !== 'A\\0B' || row.price !== 1.25 ||
            row.hi !== Number.MAX_SAFE_INTEGER || row.lo !== Number.MIN_SAFE_INTEGER ||
            !(row.empty instanceof Uint8Array) || row.empty.length ||
            !(bytes instanceof Uint8Array) || bytes.length !== 2 || bytes[0] || bytes[1] !== 255)
          throw Error('Unexpected SQLite types')
        bytes[1] = 0
        const again = cols.all()[0]
        const desc = Object.getOwnPropertyDescriptor(again, 'label')
        if (!desc?.enumerable || !desc.writable || !desc.configurable ||
            !(again.art instanceof Uint8Array) || again.art[1] !== 255)
          throw Error('SQLite values must be owned by the result')
        const wide = Array.from({ length: 80 }, (_, i) => 'v+' + i + ' AS c' + i).join(',')
        const list = db.prepare('WITH nums(v) AS (VALUES (10),(20),(30)) SELECT ' + wide + ' FROM nums ORDER BY v').all()
        if (list.length !== 3 || list.some((item, n) => Object.getPrototypeOf(item) !== null ||
            Object.keys(item).length !== 80 || Object.values(item).some((v, i) => v !== 10*(n+1)+i)))
          throw Error('Wide SQLite result changed')
        const empty = db.prepare('SELECT 1 AS n WHERE 0')
        if (empty.get() !== undefined || empty.all().length) throw Error('Expected empty results')
        db.exec('CREATE TEMP TABLE tracks(id INTEGER PRIMARY KEY); INSERT INTO tracks VALUES (1),(2)')
        const cached = db.prepare('SELECT * FROM tracks WHERE id >= ? ORDER BY id')
        if (Object.keys(cached.get(1)!).join() !== 'id') throw Error('Unexpected initial schema')
        db.exec("ALTER TABLE tracks ADD COLUMN title TEXT DEFAULT 'Moon'")
        const changed = cached.all(1)
        if (changed.length !== 2 || changed[1].id !== 2 || changed[1].title !== 'Moon')
          throw Error('Expected recompiled SQLite columns')
        // Ordinary generated columns and triggers must still compose after
        // the expression depth and defensive mode backports.
        db.exec(\`
          CREATE TEMP TABLE sale(price INTEGER, quantity INTEGER,
            subtotal INTEGER GENERATED ALWAYS AS (price * quantity) VIRTUAL,
            total INTEGER GENERATED ALWAYS AS (subtotal + 5) STORED);
          CREATE TEMP TABLE journal(amount INTEGER);
          CREATE TEMP TRIGGER save_total AFTER INSERT ON sale
          BEGIN
            INSERT INTO journal VALUES(new.total);
          END;
          INSERT INTO sale(price,quantity) VALUES (12,3),(2,5);
        \`)
        const invoice = db.prepare('SELECT sum(amount) AS paid FROM journal').get()
        const lines = db.prepare('SELECT subtotal, total FROM sale ORDER BY price').all()
        if (invoice?.paid !== 56 || lines.length !== 2 || lines[0].subtotal !== 10 ||
            lines[0].total !== 15 || lines[1].subtotal !== 36 || lines[1].total !== 41)
          throw Error('Generated columns or trigger results changed')
        for (const bad of ['SELECT 1 UNION ALL SELECT 9007199254740992', 'SELECT -9007199254740992']) {
          let rejected = false
          try { db.prepare(bad).all() } catch (error) { rejected = error instanceof RangeError }
          if (!rejected) throw Error('Unsafe integer escaped a SQLite result')
        }
        let failed = false
        try { db.prepare("SELECT 1 UNION ALL SELECT json('broken')").all() }
        catch (error) { failed = (error as {code?: string}).code === 'ERR_SQLITE_ERROR' }
        if (!failed || cached.get(2)?.title !== 'Moon') throw Error('SQLite step recovery failed')
        return Response.json(db.prepare(\`
          SELECT sqlite_version() AS version,
            (SELECT sum(subtotal) FROM sale) AS subtotal,
            (SELECT sum(amount) FROM journal) AS recorded,
            sqlite_compileoption_used('OMIT_LOAD_EXTENSION') AS omitted,
            sqlite_compileoption_used('ENABLE_FTS3') AS fts3,
            sqlite_compileoption_used('ENABLE_FTS4') AS fts4,
            sqlite_compileoption_used('ENABLE_FTS5') AS fts5,
            sqlite_compileoption_used('ENABLE_RTREE') AS rtree,
            (SELECT count(*) FROM pragma_module_list
              WHERE name GLOB 'fts*' OR name GLOB 'rtree*') AS modules,
            (SELECT value FROM json_each('{"songs":[7]}', '$.songs')) AS eachValue,
            (SELECT atom FROM json_tree('{"songs":[7]}', '$.songs') WHERE type='integer') AS treeValue,
            (SELECT value FROM jsonb_each(jsonb('[7]'))) AS binaryEach,
            (SELECT atom FROM jsonb_tree(jsonb('[7]')) WHERE type='integer') AS binaryTree
        \`).get())
      } finally { db.close() }
    }
  `)
}

export async function checkDatabase(server, host) {
  const response = await server.get('/capabilities')
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.deepEqual(result, {
    version: host.sqlite, omitted: 1, fts3: 0, fts4: 0, fts5: 0, rtree: 0, modules: 0,
    subtotal: 46, recorded: 56, eachValue: 7, treeValue: 7, binaryEach: 7, binaryTree: 7
  })
  console.log('Verified SQLite ' + result.version + ' row semantics and JSON without FTS, R-Tree or extension loading on ' + host.target)
}
