# Runout Records with page actions

Open a record, save it and follow **Saved picks**. The header and record cards agree on the first HTML response. Try the same flow with JavaScript disabled. With React active, switch to list view first, search for Blue Hour and use Enter to save it. Changing the selection keeps the view and keyboard focus.

From a prepared workspace, create the app in a new directory.

```sh
npm run create:shop-actions
cd .work/action-shop
../../node_modules/.bin/bless dev --no-open
```

The private workspace CLI still uses the historical executable name. The packaged CLI is `vessel`. This example uses the checkout's dependencies and stores its SQLite database in the generated app's `.data` directory. The standard server requires a Node version with `node:sqlite`. Run `../../node_modules/.bin/bless build --standalone` from the app to package the workspace standalone executable on a supported machine.

## How it works

- The generator copies the [record shop](../shop) without touching its benchmark inputs. It replaces the JSON write endpoint with [one server action](change.server.ts) shared by the catalog, detail and saved pages.
- The form sends the requested final state, `save` or `remove`. Repeating it leaves the record in that state. The server verifies the record, route parameter and intent, then applies the change in a SQLite transaction. A missing cookie returns 401. An expired or unknown key returns 409. Reload and review your shelf before choosing to submit again.
- The first private GET gives the browser a random shelf key in an HTTP-only cookie. The [session code](reserved.server.ts) reserves that key for 30 minutes. The first save promotes it and inserts the record in the same transaction. If the writer dies after commit, open **Saved picks** with the same cookie to see the result. A second HTTP-only cookie with a unique name preserves the key if another initial visit arrives late. Clearing the cookies or opening a second profile loses that association. For recovery across sessions, associate the shelf with an authenticated account.
- Each loader returns the shopper's selections in `data.initial`. These reads are private. The one layout passes its direct page child's props to the [shelf provider](picks.tsx). The provider holds the view preference. It gets the saved count and cards from the latest server response.
- The layout uses React context, so the compiler keeps full hydration. JavaScript is optional for the core shopping flow. With scripting off, ordinary browser navigation replaces each page. Filtering as you type and the view switch require JavaScript.

### Two tabs and one shelf

Two tabs can visit the shop before either has a cookie. Both replies set `runout` so older versions can still read an activated shelf. Each reply also sets a separately named `runout_tab_` cookie with the same key. The extra name has its own random suffix. It contains no part of the key.

A late reply can replace `runout`. When the browser presents multiple tab cookies, the server checks that one matches the current key and looks for a single active shelf. A private GET restores that key and expires redundant tab cookies. A save checks again after obtaining the write lock. It never combines two active shelves. Two active identities or more than 32 matching tab cookies produce a conflict (409). A tab cookie alone cannot edit a record. Treat both cookies as private. Clear both the primary cookie and all tab cookies to forget a shelf.

An unused reservation can expire before the shopper returns. Its cleanup does not invalidate a different, active shelf presented by the same browser. Expiring the active session itself makes the records unavailable. The extra cookie adds 86 bytes to the ordinary Cookie header before transport compression. There is no new client code. Existing single-cookie sessions still work.

### Storage limits

Concurrent first visits share one opening connection per worker. When an older writer or a recovering replica delays the move to WAL, the example retries only that journal setting for up to 1.5 seconds. It recognizes SQLite's extended busy codes, including `SQLITE_BUSY_RECOVERY`. The schema changes run once per open. An exhausted wait returns a private 503 so a later request can open the database again.

After the database opens, a [writer](writer.server.ts) waits up to two seconds to acquire a SQLite write transaction. The shop asks SQLite to wait up to 5 ms per lock attempt. It uses 450 ms on older executables without `tryBeginImmediate()` to absorb short bursts. If the lock stays busy, one writer retries every 12 ms. Other writers wait in order. A queued visitor can cancel or reach their own deadline while the first writer is still waiting. Readers can still see committed shelves. A synchronous database call can delay the worker beyond the deadline. Only a busy `BEGIN IMMEDIATE` is safe to repeat. If time runs out, the example returns HTTP 503 with `Retry-After: 1` and keeps the existing shelf. The save itself and its commit run at most once per action.

The example limits unused keys to 16,384. A new visitor gets 503 with a retry interval when the pool fills. Existing shelves still work. Each new reservation writes to SQLite. If nobody saves, 16,384 private visits from fresh cookie jars within 30 minutes will fill the pool. Size the limit for your traffic and monitor it separately from the server's connection limit. The [published comparison](../../tools/npm/benchmarks/actions.mjs) requests the original fixture explicitly to preserve its inputs.

An existing shop keeps its active sessions and records. The schema adds two tables. Both versions of the example can read an activated shelf. Only the updated action understands a pending key. Update all writers before relying on first-save recovery. When rolling the SDK back, keep the updated example on both sides. Visitors with a form opened before their first cookie was issued must reload it.

From the repository root, run `npm run test:shop-actions -- --browser`. To exercise the packed SDK and its V8 executable, first run `npm run pack:npm` and repeat the test with `--packed --browser`. Each engine uses a fresh temporary database. See [the smaller shelf](../shelf/app/page.tsx) for a page whose direct visit requests zero browser scripts.
