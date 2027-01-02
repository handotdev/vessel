# Roll out, reconcile and restore the record shop

Run the [local rehearsal](README.md) before changing a deployment. The test creates everything it touches, including the shop accounts, database files, loopback network endpoints and TLS key. The paths, locks, cookies and request headers under `tests/production` are test fixtures. Keep them out of application code.

## Choose the server

| Use case | Choose | Check before rollout |
| --- | --- | --- |
| Full-stack React, npm drivers, lifecycle hooks, streaming pages or multipart forms | Regular Blood listener with Node.js | Match the supported Node version and production dependencies. Verify the pool closes on shutdown. |
| App that fits the executable subset | Blood with V8 | Build the exact target. Inspect the executable receipt, link every server dependency and run the application on that architecture. Keep data and secrets outside the file. |
| Custom server limits outside the native envelope | Direct Node listener | Test separately. Its measurements cannot substitute for the Blood listener. |

Run `vessel check --standalone --json` on the current sources before retrieving a host. A `blocked` result lists route or compiler issues. A `linked` result does not exercise the host, snapshot generation or runtime code. Build the intended target and run `vessel verify` before rehearsing.

Use `vessel explain /path --json` on a built route. `requires-node` identifies unsupported features. `unchecked` still needs the standalone build and dependency check. `packaged` means the compiler emitted an executable. None of these states certifies a driver or a production environment. See the [runtime contract](../../../tools/npm/framework.md#standalone-runtime).

## Test a busy worker

Start with one V8 worker. If a synchronous handler can stall unrelated requests, try `VESSEL_WORKERS=2 npm start` on the standalone build. Recheck the memory limit and the database connection budget for every replica. Two requests from the same visitor can run on different workers. Keep session state out of module globals.

After packing, run `node tests/production/worker-scheduling.mjs`. The test holds a save before and after commit while eight other visitors read their own records. It also disconnects a client that sent a form behind a GET on the same connection. A fresh read must find the change, and every worker must accept new work. The test covers two and four workers. Compare regular traffic separately.

## Deploy and drain

The SDK rehearsal keeps the application the same. [The shop test](../../../tests/shop-actions.mjs) separately opens the original SQLite file on the revised shop, checks existing sessions and reads activated shelves after rollback. A writer running the original application will create a different session if given a pending key. Keep the new application on all first-save writers, including the previous SDK during a rollback. An old form without a cookie needs a fresh GET.

1. Record the commit, package integrity, runtime descriptor and final executable hash. Keep A, B and **both** sets of immutable browser assets available. A file whose URL collides with different bytes fails the rehearsal. Use a compatible schema throughout the rollback window. Keep old columns until old processes and tabs have aged out.
2. Put the listener behind the trusted TLS proxy. Set the canonical public `VESSEL_ORIGIN` and validate the host at the proxy. Constrain request bodies and timeouts on the actual ingestion path. Keep private responses out of shared caches. Check an anonymous and an authenticated read, then HTML and navigation. Inspect `X-Bless-Engine` at the upstream boundary. Retain the release and engine identity in operator logs without cookies, form contents or session IDs.
3. Start B out of rotation. Require readiness and a known application response. Serve requests on A and B during overlap. Read an A write on B and a B write on A. For an opted-in public page, check the anonymous `X-Bless-Cache: prerender` marker and the absence of that marker on a signed-in read.
4. Move traffic to B. Remove A from new assignments. Wait for its active requests to finish and signal graceful termination. Check exit status, active work, pool connections and queue depth. The [fault drill](../../../tests/production/faults.mjs) separately signals a process with an active write and checks its acknowledgement. The executable's host is the restart unit. The default listener can replace its renderer.
5. To roll back, check A against the **current** data before shifting any traffic. Reintroduce A, verify both users, move the remaining traffic and drain B. Keep serving both asset sets until old tabs no longer need them. A code rollback normally preserves the current database.

### Investigate a regular server error

On builds that include SQLite diagnostics, set `VESSEL_ACCESS_LOG=json` on the regular server. Match the response's `X-Vessel-Request-Id` to a `vessel.request` log entry. Check `status`, `outcome`, `stoppedAt` and the optional `sqlite` name. A busy or locked result points to contention. Check database and volume limits for `SQLITE_FULL`. For `SQLITE_IOERR_SHMSIZE`, check the volume and permissions for the shared memory file next to the database.

A name only describes an error that reached the renderer. A missing name leaves the cause unknown. Earlier SDKs and the standalone executable have different diagnostics. Check durable state even if the action logged a failure.

## Handle an interrupted write

Track SQLite lock waits separately from exhausted HTTP slots. The [shop](../../../examples/shop-actions/writer.server.ts) allows two seconds for admission after the store opens. The current shop gives each SQLite attempt a 5 ms wait on Node and on executables with `tryBeginImmediate()`. Older executables use 450 ms. A waiting writer yields for 12 ms between attempts so unrelated reads can see the committed snapshot. Check `dbWriteDeferrals`, the queue and `dbBusy` together. The first counter measures declined attempts before any transaction starts. Older hosts omit it. At startup, use a single migration owner when possible. This example tolerates an overlapping transition to WAL and never repeats migration SQL. A timeout returns an uncached 503. Unused shelf capacity has a different limit and retry interval. The client cannot infer the outcome of a POST from the status or retry interval alone. Check the journal or shelf before offering a new submission. Investigate storage latency and long writers if this occurs under normal load. The release check still fails on a busy event in the timed standalone worker metrics.

A surviving default listener can return a 502 or 504 before the renderer answers a POST. For enhanced forms it returns the framework error envelope. A native form receives HTML. Both ask the visitor to check the result before submitting again. If the entire executable disappears, the proxy owns the failure. See [how the rehearsal gateway responds](../../../tests/production/proxy.mjs) before configuring a production proxy. It preserves a real upstream error, labels a gateway error separately, sends no cacheable response and never fabricates an engine identity. Once a partial reply has started, close the stream.

Do not configure proxy retry or client replay for arbitrary POSTs. An absent acknowledgement is ambiguous. Read the application journal on the authoritative store using the authenticated owner and the original operation ID. Never infer success solely from a redirect or the final contents of a set.

| Observation | Response in the rehearsal |
| --- | --- |
| Operation committed at the expected revision | Return the committed outcome. No new write. |
| Operation absent and the original writer has definitively stopped | Recheck the revision. Only the application may resubmit that durable intent with the same ID if still valid. |
| Conflicting identity, parameters or revision | Reject, refresh and ask for a new decision. |
| Store unavailable or outcome uncertain | Leave it pending for reconciliation. Do not replay. |

In the [fixture](../../../tests/production/app/account/ledger.server.ts), the revision update and operation entry commit together. Action entry and accepted attempts are different counters. The tested operation increments one revision and has no external side effects. An application with payments, email or another system needs its own durable delivery and reconciliation policy.

For an interrupted first save, open **Saved picks** in the same browser. Each private page sets an HTTP-only cookie before the first form. SQLite promotes its pending key and records the first save atomically. If the writer has stopped, the operator can distinguish a rollback from a commit using the pending and `first_saves` rows on the authoritative store. Do not log the key. A later removal can leave an empty shelf even after a successful first save. If the key is missing or expired, the anonymous shop cannot recover an identity. Do not use an anonymous cookie as an account recovery mechanism.

If two tabs open together, the action shop keeps a separate HTTP-only cookie for each initial reservation. The request must carry the original `runout` cookie and a matching tab key to reconcile multiple reservations. Return to **Saved picks** before changing the shelf. A late page can still display its old empty state until the next read. Treat every tab cookie as a credential. Exclude Cookie and Set-Cookie from logs, forward each Set-Cookie separately, and clear all shelf cookies together. A 409 from competing active keys needs review. Never merge the records or retry the save automatically.

An unused key expires after 30 minutes. A fresh reservation removes at most 64 expired keys. The example allows 16,384 pending shelves and returns 503 with a 60 second retry interval to new visitors at capacity. Watch this separately from worker saturation. Existing shoppers can still edit their picks. The shop has a 30 day cookie lifetime. Review the size, write rate, cleanup budget and expiration rules for the actual workload.

Two accounts can both be at revision zero. If another tab signs into a different account, the old form still carries the first account's revision. The shop's account form includes the public owner identifier it was rendered for. The server looks up the authenticated owner using the cookie, then rejects a missing, duplicate or mismatched identifier with 409. Only the server's lookup chooses a row to update. Never authorize a user with a hidden field. On conflict, reopen the account, check who is signed in and confirm a new intent. Logout follows the same rule.

## Practice backup and restore

Use the packed SDK pinned by the docs lock and place its runtime archives in the same folder.

```sh
sdk=$(node -p 'require("./examples/docs/package-lock.json").packages["node_modules/vessel-react"].version')
previous=".work/phase2/baseline/vessel-react-$sdk.tgz"
```

Run `npm run test:rehearsal -- --from "$previous"`. The [operator drill](../../../tests/production/operator.mjs) is part of that command and runs separately for each engine.

1. Write two private shelves and two revisions. Confirm both on the new build. Open a third shelf and leave the first form unsubmitted. Stop new assignments and verify an uncacheable 503 with a retry interval. Drain both replicas and stop all writers.
2. Use `VACUUM INTO` to take each SQLite snapshot during the same quiescent interval. Keep the files together, record their digests and retain the manifest digest separately. Copying a live main database file can omit committed WAL pages.
3. Reject a mismatched manifest. Verify both files before starting a process. Restore into a fresh private directory, verify the copies, run integrity and foreign-key checks and compare every fixture row. Keep the original volume intact.
4. Start A on the restored stores. Confirm the two independent shelves and revisions `[1, 1]`. Submit the pending form and apply one new account operation. Require `[2, 1]` on both A and B, three journal entries, three first saves and an unchanged original copy.
5. In a real incident, account for changes after the snapshot before opening writes. The drill exercises a controlled maintenance window. It provides no recovery guarantee for a lost host or a shared network filesystem.

## Detect overload and return to service

Run `npm run test:recovery -- --from "$previous"`. The drill pauses four 1 MiB transfers, checks another reader, then sends a deliberate 288-request burst. Its local alert fires after at least five 5xx responses in a batch and clears only after at least 20 consecutive healthy results in a clean batch. The recovery batch contains 32 reads. These are drill thresholds. Set real thresholds from measured capacity and service objectives.

Inspect refusals, lost connections, active requests, CPU, memory, file descriptors and any V8 worker errors. Compare resource counts again after idle connections expire. Stop advancing traffic on any unexplained error, wrong identity, duplicate effect, missing acknowledgement after graceful drain or sustained growth. Isolate the unhealthy replica, preserve evidence, restart only after checking its store and keep the surviving replica available.

Both SQLite replicas in this exercise share local files on **one host**. The separate [PostgreSQL drill](../../../tests/production/postgres.mjs) uses a real driver with disposable data, schema changes, pool loss and reconnects. Neither test establishes multi-host database failover, regional recovery or behavior behind a particular provider's edge.

## Rehearse a PostgreSQL upgrade

Use the previous SDK and the private candidate on default Vessel. Install the optional driver and prepare the two pinned local images as described in the [test guide](README.md#run-the-additional-checks). Use a new output path.

```sh
sdk=$(node -p 'require("./examples/docs/package-lock.json").packages["node_modules/vessel-react"].version')
previous=".work/phase2/baseline/vessel-react-$sdk.tgz"
npm run test:postgres -- --pilot --from "$previous" --output .work/postgres-pilot.json
npm run test:postgres -- --load --from "$previous" --output .work/postgres-load.json
```

Both commands run the short driver checks first. Those include a blocked transaction that loses its database connection, an explicit reconciliation and a graceful stop with a pending write. The extended [workload](../../../tests/production/postgres/upgrade.mjs) then uses a separate set of accounts on the same disposable database. The pilot uses 400 identities. The longer drill uses 10,000.

1. Start both SDKs with the same application code behind one local TLS proxy. Warm both pools. Make a native form submission on the old version for each identity. Add a backward-compatible column while those writes are running.
2. Read the changes on the new version. Retire the old pool's idle connections while the new version serves traffic. Test duplicates, stale revisions and a form from another account. Require new connections when the old version rejoins.
3. Make another change on the new version. Return to the old version for an HTML read, then repeat the idle connection interruption in the other direction. Write with both versions serving, expire every tenth account and finish with reads on the old version.
4. Check the proxy counts against both shutdown counters. Inspect every revision and journal row in PostgreSQL. Check both pools are empty before shutdown and remain closed afterward. Compare memory and file descriptors after 12 idle seconds. The full run samples them again after one minute without forcing garbage collection.

The receipt reports each pass separately at 400 requests/s. The passes have different work, including planned 401, 409 and 422 responses. Use the [matched comparisons](README.md#qualify-one-candidate) for version-to-version performance. This test covers a local network namespace and memory-backed storage. It provides no evidence about remote database latency or disk failure.

### Investigate retained memory

Repeat on the same two processes. Allow about 21 minutes. The server samples below are opt-in and separate from the normal workload.

```sh
npm run test:postgres -- --load --retention --from "$previous" --output .work/postgres-retention.json
```

Each window adds 10,000 accounts and checks all the previous accounts again. The starting versions follow A, B, B, A. Both pools lose idle connections and must reconnect in every window. The migration runs only in the first one.

Check `windows` for the response counts, idle process-tree RSS and descriptors. Match the renderer samples by timestamp to distinguish JS heap use from memory held by the listener or other parts of the renderer. The test records JS heap size, external memory and pool counters every two seconds. It leaves garbage collection to the runtime. Check whether retained resources keep rising across windows with the same role. A single high RSS reading cannot establish a leak.

### Compare saves and duplicates

The upgrade drill changes the workload when it changes servers. To compare versions, run both servers through identical saves and explicit duplicate submissions. Allow about 36 minutes for the full comparison. Use `--pilot` in place of `--load` to check setup first, with a different output path.

```sh
npm run test:postgres -- --load --compare --from "$previous" --output .work/postgres-compare.json
```

Each version runs first in eight of the 16 pairs. Each side gets a fresh process, an empty journal, 1,600 warmup saves, 10,000 measured saves and 10,000 explicit duplicates at 400 requests/s. A second submission must return the original revision and create no second journal entry. The driver checks every owner, the process IDs across samples, the action count, closed pool and descriptors after idle. It holds the database server constant across launches.

Keep the scheduled latency. It includes dispatch delay. For each POST, the client also measures elapsed time and reads the handler duration from `Server-Timing`. The remainder includes both network hops, proxy and scheduling. It cannot isolate database time. `slowestPercent` groups the same slowest round trips for all three measurements. `timerGapMs` is the longest gap observed by a 10 ms timer in the driver. A long gap can explain why arrivals came late. Investigate the driver and host before attributing a spike to either server.

### Recheck saved database evidence

Use the original package files. These commands do not start Docker or write reports.

```sh
npm run test:postgres -- --check .work/postgres-load.json --from "$previous"
npm run test:postgres -- --check .work/postgres-retention.json --retention --from "$previous"
npm run test:postgres -- --check .work/postgres-compare.json --compare --from "$previous"
```

The [verifier](../../../tests/production/postgres/audit.mjs) rejects pilots, mismatched versions, missing windows and inconsistent counts. A repeatable increase over 5% under the [paired rule](EVIDENCE.md#interpret-performance) fails the full comparison and the offline check. Keep the receipt even when the command exits with a failure. Rechecking counts cannot replay the original database transactions.
