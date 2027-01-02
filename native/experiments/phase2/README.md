# Rehearse a Vessel release

This is a local release test for the npm SDK and the hosts that it actually ships. Run the [record shop](../../../examples/shop-actions/create.mjs) behind a loopback TLS proxy, keep a browser tab open across a version change, interrupt a writer and return to the previous build. Every store and identity is disposable. See [how to interpret the evidence](EVIDENCE.md) for the counting rules and regression tests.

The ordinary server uses Blood and a Node.js renderer. The executable uses Blood and embedded V8. The direct Node listener is a routing control. [Operating procedures](OPERATIONS.md) cover upgrade, recovery and restore. See [release checks](../../../tools/npm/RELEASE-READINESS.md) for the separate hosted requirements.

[Prepare the offline starter or native hardware test](../../../tests/production/HANDOFF.md) for a tester who has no existing checkout.

## Run the demo

Use a prepared checkout with Chrome. From the repository root, run one command for a guided browser session. Press Return at each stop. Let the controller do the clicking so that it can count submissions.

```sh
npm run demo:production
```

For a deterministic rehearsal without a visible window, run the following command. It covers both engines in each position, JavaScript on and off, the storage and crash barriers, and restoring the database. The browser also changes accounts while two older tabs hold an update and a logout form. Both stale forms must fail without affecting the new account. Omit `-- --browser` for a quick server-only check on each change.

```sh
npm run test:rehearsal -- --browser
```

These commands build **two revisions with the candidate SDK** unless you add `--from`. For a real upgrade, supply the previous SDK from the [website lock](../../../examples/docs/package-lock.json). The packer's previous runtime tarballs belong beside it with their original names, especially when the host version changes. Use the following paths for this rehearsal.

```sh
sdk=$(node -p 'require("./examples/docs/package-lock.json").packages["node_modules/vessel-react"].version')
previous=".work/phase2/baseline/vessel-react-$sdk.tgz"
npm run demo:production -- --from "$previous"
npm run test:rehearsal -- --browser --from "$previous" --output .work/rehearsal.json
```

The demo starts A on the default server. B joins and answers a read. Traffic moves to the executable while the original tab still shows A. The proxy holds the response to one real form submission. The controller kills B, reads the durable result on A and restarts B before releasing that response. A second visitor saves a different record. The controller rolls back and checks both tabs. The same actions run with scripting disabled. Pass `--verify` to the demo to run the two walks without prompts.

By default, the writer stops **after** the proxy receives the acknowledgement. To see what happens if the proxy never hears back, use this variant.

```sh
npm run demo:production -- --from "$previous" --lose-reply
```

Expect one HTTP 502 per browser mode. The writer stops after commit and before sending headers. Press Return to open the shelf with a new GET. The first visitor still sees Blue Hour and the proxy has forwarded only one form. Add `--isolated` for the Linux executable in the next section.

The [writer pressure check](../../../tests/production/pressure.mjs) starts both replicas against a locked database before the first migration. Each pairing must open 160 private shelves, then survive separate 420 ms holds on the account and shelf writers at 320 requests per second. The proxy must have an unanswered native form to each replica at release. Run it alone with `node tests/production/pressure.mjs --from "$previous"`. The gate still rejects any busy errors in standalone worker metrics.

To repeat the mixed startup race, run `node tests/production/pressure.mjs --from "$previous" --cold-rounds 120`. Every round starts the previous default server and candidate executable on a fresh database. It holds the writer until both replicas owe a response, verifies 160 private first visits, then checks 160 more requests including 40 forms against both stores. This focused command skips the later writer holds. The full rehearsal always runs all four pairings and both holds.

The browser rehearsal includes a [SQLite contention check](../../../tests/production/contention.mjs). To run that check alone on the two SDKs and both engines, use `node tests/production/contention.mjs --from "$previous"`. A deliberate 1.7 second writer must allow both queued saves and a concurrent read. Longer holds must refuse new work and preserve the previous revision. The timed workload still permits no unexpected refusals.

The [two-tab check](../../../tests/production/tabs.mjs) holds a real GET and its headers at the proxy while a second tab saves a record on the new replica. Both tabs start with the same empty cookie jar. The held response must replace the primary cookie. The new replica and the rollback must still show the saved record, without a second POST. A separate profile must remain empty. The check runs with JavaScript on and off and includes a worker exit after commit. Half the cases expire and remove the unused reservation before the next read. The saved shelf must stay visible until its own session expires. The test then expires the active session and checks that both the record and its credentials disappear from the new page.

The [first-save rehearsal](../../../tests/production/first-save.mjs) also kills the writer before commit. Both the original server and a replacement must agree on whether the save took effect. Only a confirmed rollback permits an explicit second click. The account form uses a durable operation ID to reconcile independent changes.

To exercise slow background reads during that recovery, run `VESSEL_TEST_BROWSER=firefox node tests/production/first-save-network.mjs --from "$previous"`. The [focused test](../../../tests/production/first-save-network.mjs) delays the route index and icon. Each visitor must finish the observed reads before the test replaces the page. Every failed read still counts as a failure. The regular browser test keeps its normal HTTP cache.

### Watch a truly Node-free server take over

With the [pinned Docker image](../../../tools/npm/template/Dockerfile.vercel) already available locally, add `--isolated`. The following command starts the guided version. For a noninteractive walk add `--verify`. Add `--output .work/demo.json` to save the result.

```sh
npm run demo:production -- --isolated --from "$previous"
```

The [Linux demonstration](../../../tests/production/isolated.mjs) builds A and B from the same record shop. A uses Node.js. B runs as one executable in an untagged filesystem with just the six declared system libraries. The controllers and browser run separately. The two applications share private Linux loopback and disposable SQLite files in shared memory. Each save must survive process loss. This demonstration provides no power-loss guarantee. The longer rehearsal uses files on the host disk.

The browser connects to the host proxy over HTTP/2. Pipes carry the upstream bytes into the network-disabled containers. No container port is published. The demo removes its containers and temporary image on exit. Use the ordinary proxy for timing measurements.

To keep the proof, add `--record .work/record-shop.html`. The demo captures five screens from each session mode and the corresponding proxy counters. It checks the self-contained file in a fresh browser context at three widths with JavaScript disabled. The file uses only inline styles and recorded local images. Keep it outside Git.

```sh
npm run demo:production -- --verify --isolated --from "$previous" --record .work/record-shop.html --output .work/record-shop.json
```

### Stop a live executable behind nginx

The [nginx rehearsal](../../../tests/production/nginx.mjs) runs both standalone builds behind the same TLS endpoint. Prepare the checkout and previous SDK as above. Cache the [client image](../../../tools/npm/template/Dockerfile.vercel) and the nginx image pinned in the test for the target platform. The test runs offline on a private Docker network. It publishes no ports and mounts no host directories.

```sh
node tests/production/nginx.mjs --from "$previous" --output .work/nginx.json
```

The default Linux architecture matches the test driver. Pass `--target linux-arm64` or `--target linux-x64` to select it explicitly. Use a new output file for each run. A translated run checks functionality only.

Each trial starts two unprivileged servers. Each server contains one executable and six shared libraries. A separate Node client reads an HTML form on the previous version and submits it on the candidate. While a second visitor saves, the controller stops the candidate before commit in one trial and after commit in the other. Expect one 502 per trial. The client checks the durable journal and the previous server's view before resubmitting only the rolled-back save. It also checks a deliberate duplicate and a stale form. Both visitors must finish with exactly one change each.

The client keeps one HTTP/2 connection open through both switches. The test compares each response with nginx's upstream address and status, checks both builds' hashed assets on every visit and verifies the action counts independently in SQLite. The test uses the shop's private crash controls and same-host shared memory. It does not test power loss or qualify a hosted deployment. Never expose this fixture as an application.

## Prepare a checkout

Use Node 22 with `node:sqlite`, npm 10, Git, tar, OpenSSL, Chrome and a supported macOS ARM64 or glibc Linux target. Match the CI Node release for qualification. On macOS the benchmark meter uses Clang and executable assembly needs codesign. Check [the native instructions](../../README.md) before changing binaries. The pinned npm hosts and listeners are restored from this checkout. A source compiler is unnecessary for these tests.

```sh
set -e
npm ci --ignore-scripts --include=dev --include=optional
npm run prime:npm
npm run restore
VESSEL_NPM_VERSION=0.2.0-alpha.32001 npm run pack:npm -- --preview
npm run test:rehearsal
```

The version above identifies a private test pack. Nothing in these commands publishes a package. For a disconnected run, populate the project npm cache first and set `npm_config_offline=true`. Keep the previous pack separate before packing another version. An SDK archive must match the integrity in the website lock, its runtime must match the SDK's runtime list, and the emitted app executable must match its own build receipt.

## Make one local beta decision per deployment mode

Start in a clean checkout with the private pack above and the pinned previous SDK. The test uses a new directory. Allow about six hours on AC power and keep several GB free for the two builds, SQLite journals and browser profiles. Stop other benchmarks. Use an earlier receipt only for the exact same commit and package bytes.

```sh
node .github/scripts/release-receipt.mjs record
npm run test:beta -- --from "$previous" --dir .work/beta
```

To keep a safety margin on a shared disk, set `VESSEL_TEST_MIN_FREE_MIB` to a positive whole number before running the command. For example, `export VESSEL_TEST_MIN_FREE_MIB=3072` requests a 3 GiB margin. Leave it unset to skip the check. It samples available space during setup, before preparing apps and at each traffic change in a soak. It cannot reserve space or prevent other writers from filling the disk between samples.

A stop during traffic lets outstanding requests settle and attempts to reconcile every issued operation. Keep the log and use a fresh directory for the next attempt. A storage stop never qualifies for `--resume-soaks`. The check also applies to any verification step that rebuilds test apps.

Start with `.work/beta/verdict.json` and `.work/beta/mixed/report.md`. The command runs the full release comparison with all four upgrade directions. A separate 16-pair comparison uses the same source, including the opt-in for public snapshots, with `--no-prerender` on the new executable. It checks every request actually rendered live. The shop, fault, memory, build and mixed rollout checks still apply. A live result cannot replace a snapshot comparison.

A blocked mode returns a nonzero exit even if another mode passed locally. A missing verdict means the checks are incomplete. A mode with clean local evidence stays `unverified` pending native coverage, review and a test on the intended host. To check an existing verdict, run the command again with `--check` on the original commit. It rebuilds both executables, verifies the pack, rereads the raw reports and compares its decision without repeating the traffic. Use `--resume-soaks` only after a recorded clock interruption as described below. Other failures require a fresh directory.

## Run the additional checks

From the same prepared checkout, use these commands with the `previous` variable above.

```sh
npm run test:standalone:package
node tests/production/uncertain.mjs --from "$previous"
npm run test:embedded-routing -- --browser
npm run test:embedded-compat
node tests/production/wire.mjs --from "$previous" --output .work/direct-visits.json
npm run test:recovery -- --from "$previous" --output .work/recovery.json
node tests/rollout.mjs --from "$previous"
```

For browser coverage set `VESSEL_TEST_BROWSER` to `chrome`, `firefox` or `webkit`, using the matching installed browsers. Use `PLAYWRIGHT_BROWSERS_PATH` for a shared cache. The long runner also recognizes separate `VESSEL_FIREFOX_CACHE` and `VESSEL_WEBKIT_CACHE` directories.

Docker checks use locally available images and temporary storage. The staging option below selects private local containers. It cannot establish how a hosting provider will handle these requests.

```sh
node tests/linux-runtime.mjs
npm run test:embedded-routing -- --linux
npm run test:isolated
npm ci --prefix tests/production/postgres --ignore-scripts --no-audit --no-fund
npm run test:postgres
node tests/delivery-proxy.mjs --staging --from "$previous"
```

### Install and run in a private Linux container

The optional [installation check](../../../tests/production/linux-install.mjs) uses the pinned Node image already on this machine. It starts from a clean, packed checkout with a release receipt. If the pack has no receipt yet, run `node .github/scripts/release-receipt.mjs record` on the original packing commit first. Keep the receipt with those packages. Set `RECEIPT_DIGEST` to an independently recorded SHA-256 to check the local receipt against it.

```sh
node tests/production/linux-install.mjs --target linux-arm64
node tests/production/linux-install.mjs --target linux-x64
```

The command sends selected files, verified release archives and only the locked dependency tarballs to a disposable container. The temporary registry runs on its private loopback. No host ports, mounted directories or credentials are needed. Checks cover installation, request limits, worker recovery, shutdown, streaming, uploads, forms, routing, caching and build errors. Run the browser suite separately. Translation cannot establish native support.

If the command lists missing Linux tarballs, prime those lockfile entries before going offline. From the prepared checkout, use a scratch directory so the Linux dependencies never replace the working installation. These preparation steps can contact the public npm registry. The installation check itself always runs offline.

```sh
set -e
cache="$PWD/.work/npm"
dir="$(mktemp -d "$PWD/.work/prime-linux-XXXXXX")"
git archive HEAD package.json package-lock.json packages/blessjs/package.json packages/create-bless/package.json \
  tools/npm/typescript/package.json tools/npm/typescript/package-lock.json | tar -xf - -C "$dir"
for cpu in arm64 x64; do
  for project in "$dir" "$dir/tools/npm/typescript"; do
    npm ci --prefix "$project" --cache "$cache" --os=linux --cpu="$cpu" --libc=glibc \
      --ignore-scripts --include=dev --include=optional --prefer-offline --no-audit --no-fund
  done
done
```

## Qualify one candidate

Allow several uninterrupted hours on an otherwise idle machine. Keep power connected. The runner checks browsers, routing, compatibility, overload, fixed-rate comparisons and then one hour **per engine**, sequentially. Use a fresh directory for each attempt. Run the optional driver, container and platform tests separately. Do not run competing load tests.

```sh
npm run test:rehearsal:long -- --from "$previous" --dir .work/qualification
```

Overload and recovery use 32 rounds with balanced engine and release order. The gate recomputes the percentiles for every warmup, paused transfer probe, burst and recovery batch. It checks burst status totals, CPU, throughput and alert transitions before comparing costs. Build and fixed-rate comparisons alternate the previous release and candidate over 16 pairs of new processes. The [build comparison](../../../tests/production/builds.mjs) clears generated outputs between commands, balances the order of both commands and both releases, and checks the resulting executable hash after each build. It excludes package installation and uses a populated runtime cache.

For the shop the driver first reserves one shelf per visitor at up to 320 requests per second. It records setup latency separately. For the timed comparisons the driver offers 800 requests per second for 4 seconds of warmup and 16 seconds of measurement. Another 11 seconds with no traffic lets upstream sockets expire. The two hour-long runs keep the candidate serving on both sides of each rotation. They offer 320 requests per second, with 10,000 synthetic sessions and 120 upgrades and rollbacks per run.

On each rollback the proxy waits for a real native form on the retiring worker. It sends new requests to the previous build while that reply is pending. Every selected POST must finish with its original redirect. The shop and account alternate. Keep enough traffic for both forms to reach both workers during each overlap.

Add `--mixed` to include two more one-hour runs. Each keeps the **previous release** on A while the candidate joins as B on the **other engine**. One run goes from default to executable. The other reverses the engines. The audit requires both directions if either report exists.

The final step checks all fourteen JSON reports (sixteen with `--mixed`) and writes `summary.json` and `report.md`. Start with the Markdown report for blocking findings, measurements by workload and other cost increases worth investigating. A block for a performance regression still produces both reports and returns a failing exit code.

To recheck without generating traffic, keep the SDKs, hosts, runtime descriptors, reports and Node version unchanged. Add the same `--mixed` flag to require the extra reports explicitly. Pass `--report .work/recheck.md` to write another copy of the report to a new path.

```sh
npm run check:rehearsal -- --from "$previous" --dir .work/qualification
```

If the machine suspends during an hour, the arrival clock can jump more than two seconds in one tick. The runner stops before sending that burst. For a clean checkout with no unresolved requests it writes an `interrupted-N.json` checkpoint. Keep the original log **outside** the results directory. Confirm the host interruption separately. Only then repeat the exact command on the same machine with `--resume-soaks` appended, including `--mixed` if used originally. The command verifies the prior report digests, source commit, application packages, runtime archives, host information and plan. Each restart record works once. The interrupted run starts from **zero** with new processes and storage. The gate still checks every lane.

Use a new results directory for a changed input, a failed assertion, sustained queue growth, missing evidence or any unexplained pause. Never combine fragments of two attempts into one continuous hour.

A short pilot cannot pass the gate. A failed run needs its own log and diagnosis. Keep the first failure and repeat affected lanes on the corrected candidate. Store all raw logs, packages, keys and temporary state outside Git. The result applies to the measured release and local machine only.

### Investigate a stopped comparison

Read `Stopped arrivals` for the counts due, issued, completed and unverified. `Partial durations` covers only verified responses in the stopped batch. A separate `Reconciled partial workload` line includes earlier warmup traffic and checks all issued changes against the journal and shop. When issued replies fail validation, `Unverified workload` records up to 32 scheduled operations after outstanding calls settle. Use the numeric index to match timing, status, admission, attempts and commits. Only the independent expected state can verify the client result. A stored effect and a client acknowledgement are separate observations. An unverified reply requires investigation. Never submit the form again automatically. A full queue still fails even when every issued request reconciles.

When every unresolved request is a 500 or 503 from an account form that entered the action once and recorded no attempt, look for `effectCheck`. The driver checks the proxy, action entries, account history, shelf history and current state against the acknowledged operations. A `matched` result gives the number of changes in each store and counts the refusals in `withoutAttempt`. The requests remain unverified and the run still fails. A `failed` result means the evidence disagreed or could not be checked. Missing, incomplete or ambiguous evidence can leave the field absent. Never infer that resubmitting a write is safe from this field.

If the queue exceeded two seconds, use `Occupied slots` to see which requests were active when the driver stopped admitting work. The driver waits for outstanding calls to settle. It records every occupied slot at the standard limit of 64. For larger limits it keeps the first 64 to settle and counts the rest in `omitted`. Rows are sorted by scheduled index.

- `ageMs` measures time in the slot before the stop. `settledMs` measures how long the call took to settle afterward. A slot may be waiting for an earlier visit by the same shopper.
- If present, `resumedMs` shows when that wait ended relative to the stop. A positive value means the driver sent the request after admission had already closed.
- `verified: false` means the client could not confirm the reply. Check the journal before inferring whether a write took effect. Verified rows can include the operation type, server instance, HTTP status and selected server timings.

Each phase keeps the longest scheduled, service and dispatch delay samples. For requests taking at least 10 ms after dispatch, `tails.slow` also counts responses by type and saves the samples with the largest handler and ingress times when the server supplies them. A large handler time includes application work. A large ingress time can indicate a wait before the renderer started. Neither alone proves a storage problem.

The first command below holds a committed form until the queue fails. It also queues a second visit from the same user behind the held reply. In both cases the test must reject the run, reconcile the store and report every verified reply once. A session wait longer than two seconds increments `overdueVisits` even if the queue has already failed. A clock interruption is eligible for a restart only with zero overdue visits and complete responses.

The first command also refuses a form after two account changes, a save and a removal. It verifies all four changes and requires the inspector to reject damaged histories even if row counts stay identical.

The second command checks the **checker** after a full `--mixed` rehearsal. It reproduces the original summary before modifying disposable copies one at a time. Every corrupted copy must fail validation with no summary, even when the real comparison already failed for performance.

```sh
node tests/production/backlog.mjs --from "$previous"
node tests/production/challenge.mjs --from "$previous" --dir .work/qualification
```

### Recheck slow downloads

The recovery test makes 20 sequential reads while four HTTP/2 transfers are paused. Its p95 is the second slowest of those 20. If that triggers a block, keep the original report. Repeat the unchanged recovery drill with more processes. Then repeat the reads with and without paused transfers. Each process in the second test reports its initial 20 probes separately from the following 500. The probe batches measure a single reader. Use the separate fixed-rate comparison to assess latency under load.

```sh
node tests/production/recovery.mjs --from "$previous" --rounds 32 --output .work/confirm-overload.json
node tests/production/slow-readers.mjs --from "$previous" --rounds 32 --output .work/confirm-readers.json
```

Check whether a delay moved past request 20. Compare the maximum for requests 21 through 40 (`next20Max`) and the sum of the first 40 request times (`first40Ms`). Review the sum, p95 and p99 across all 520 probes too. Sums exclude validation time between requests. These diagnostics leave the original recovery gate unchanged.

Review both launch orders, the number of pairs over the limit and the application and proxy errors. These commands never overwrite an earlier result. Keep all reports when deciding whether a finding recurs.

### Compare the same build twice

Run this control to measure how much the host, process order and scheduler can move a result. It compiles the candidate once. A and B run that exact build in fresh processes with separate databases. Both orders use the same request schedule, contents, CPU meter and idle check. The output carries `qualifies: false`. A control result cannot replace either package in a release comparison.

```sh
npm run bench:rehearsal -- --mode control --engine blood --mix shop \
  --rounds 16 --seconds 16 --warm 4 --rate 800 --users 640 --idle 11 \
  --output .work/control-shop.json
```

Change `--engine` to `standalone` or `--mix` to `public` to repeat a different comparison. Choose a new output path each time. Omit `--from` because both processes use the locally packed candidate.

Check the control against the matching report from `test:beta`. Use the same commit, packages, machine and workload for both runs. Run them one at a time. For the default shop command above, run

```sh
node tests/production/control.mjs \
  --comparison .work/beta/mixed/final-blood-shop.json \
  --control .work/control-shop.json --output .work/control-review.json
```

Read `comparison` and `identicalBuild` separately. Each contains every launch, both orders and the metrics that exceeded the review threshold in either run. `driverP99` measures the wait from the scheduled arrival to dispatch, including waits for a free client slot. `serviceP99` measures the trip from dispatch through the proxy and back. These percentiles do not add up to the end-to-end percentile. A slow arrival clock, a full queue or an inconsistent control warrants investigation. Keep every pair and the original decision.

### Investigate signed-in reads

Use `--probe html-first` or `--probe data-first` to swap the first two signed-in reads after 14 public requests. With `--probe all-live`, a custom header makes the anonymous reads bypass prerendering. Use `--probe file-gaps` to request a public file from Blood in each of the 14 anonymous slots. Both renderers then see equally infrequent signed-in reads. Compare the signed-in requests for this control. Static files have a different payload from the page. All four runs verify the reader, the response body and the delivery mode. Run one at a time and keep these results out of the release gate.

```sh
for probe in html-first data-first all-live file-gaps; do
  npm run bench:rehearsal -- --mode compare --engine standalone --mix public \
    --from "$previous" --rounds 10 --seconds 12 --warm 4 --rate 800 --users 640 \
    --probe "$probe" --output ".work/profile-$probe.json"
done
```

The worker reports its own handler time. In each process `checks.profile` also separates the first and last quarters of timed signed-in reads, in request order. Look for changes in loader or render time as the renderer warms. Remaining round-trip time includes both transport hops, wakeup and scheduling, proxy work and response transfer. It cannot isolate those costs individually.

Two other probes help check a production decision. Both work on either engine. Keep the regular release comparison as the deciding result.

- `--probe varied` keeps exactly 14 public requests, one signed HTML request and one signed data request in each group of 16. It visits all 64 combinations of HTML and data positions in 64 groups. Each `checks.profile` entry includes `byPublicGap`. Compare the first signed request, consecutive signed requests and those after 1 to 3, 4 to 7 or at least 8 anonymous requests. `sinceSignedMs` measures time between client dispatches. Processor idle time is unknown.
- `--probe dynamic` removes `export const prerender = true` from the same page in both apps and rebuilds them. Both servers must now render all requests live with the original headers and order. This measures the effect of the change an app owner can make.

```sh
for probe in varied dynamic; do
  npm run bench:rehearsal -- --mode compare --engine standalone --mix public \
    --from "$previous" --rounds 16 --seconds 16 --warm 4 --rate 800 --users 640 \
    --idle 11 --probe "$probe" --output ".work/profile-$probe.json"
done
```

To measure what the opt-in costs an application, use the candidate for **both** builds. A renders every request live. B adds only `export const prerender = true` to the notes page. The test checks that the SDK, runtime, host and initial script sizes match. Anonymous reads must hit built responses on B. All signed-in reads must still run the loader. Omit `--from` for this diagnostic. It cannot replace a release comparison.

```sh
npm run bench:rehearsal -- --mode compare --engine standalone --mix public --probe opt-in \
  --rounds 16 --seconds 16 --warm 4 --rate 800 --users 640 --idle 11 \
  --output .work/prerender-cost.json
```

Use `--signed-interval` with `--probe opt-in` to vary how often a signed-in visitor reads the page. The final two requests of each interval are signed HTML and data. Choose an even interval of at least four requests that divides the arrival rate. Each run verifies both traffic classes, both response formats and the expected number of readers. The release comparison always uses the original 16-request interval.

At 800 requests/s, intervals of 4, 8, 16 and 32 produce 400, 200, 100 and 50 signed reads/s. To keep signed traffic at 100/s while varying public traffic, use 200, 400, 800 and 1,600 requests/s respectively. For example, run this alongside the preceding experiment, one command at a time.

```sh
npm run bench:rehearsal -- --mode compare --engine standalone --mix public --probe opt-in \
  --signed-interval 8 --rounds 8 --seconds 16 --warm 4 --rate 400 --users 640 --idle 11 \
  --output .work/400-every-8.json
```

For account reads during the full shop workload, use the following command with either engine. The `slowestPercent` group contains the slowest 1% of round trips per class in that process. It reports handler time for those exact requests. Subtracting one percentile from another would conflate different requests. The normal server reports ingress and routing separately. The executable reports the handler and its phases.

```sh
npm run bench:rehearsal -- --mode compare --engine blood --mix shop --probe account \
  --from "$previous" --rounds 16 --seconds 16 --warm 4 --rate 800 --users 640 \
  --idle 11 --output .work/profile-account.json
```

### Split file latency into driver delay and time after dispatch

Use this diagnostic if a file gets slower at p99 in the full shop. Start from a complete shop comparison for the same engine, commit and archives. Choose fresh output names.

```sh
npm run bench:rehearsal -- --mode compare --engine standalone --mix shop \
  --from "$previous" --rounds 16 --seconds 16 --warm 4 --rate 800 --users 640 \
  --idle 11 --probe files --output .work/standalone-files.json
node tests/production/files.mjs \
  --comparison .work/beta/mixed/final-standalone-shop.json \
  --probe .work/standalone-files.json --output .work/standalone-files-report.json
```

Use `--engine blood` and the matching default comparison for Blood + Node. The probe sets the full comparison defaults above, including a 64-client limit. It rejects a different plan before building. It keeps the same validation, launch order and idle checks. Only timed file requests get extra records. Each row holds the scheduled index, active client count, delay, service and total time. The last three values use integer microseconds.

Read `publicFile` and `browserAsset` separately. The app server serves `/probe.txt`. The proxy serves a different hashed JavaScript file. The report reconstructs the file latency summary and cross-checks the slow requests against the existing driver records. It then selects the slowest 1% by total time in each process, eight requests per file, and averages the stages of those same requests in milliseconds. `driverMajority` counts the selected requests that spent more time waiting for dispatch than in service. `atLimit` counts those that used the last client slot. A full set of slots alone cannot prove that a request waited in the queue.

Time after dispatch includes the proxy, server, response transfer and client checks. It does not isolate the listener. Percentiles for the two stages can come from different requests. Keep the original release result, even when the instrumented run points in another direction.

### Fill and recover the shelf pool

Run the two servers on the same candidate with a disposable SQLite file. The test fills all 16,384 unused keys through HTTPS, keeps existing customers active while the pool is full, changes and restores a pick, then uses the last available slot. It follows real expiration for over 30 minutes. New visitors must be admitted again while every active shelf and first-save receipt stays intact.

```sh
node tests/production/turnover.mjs --output .work/shelf-turnover.json
```

For a quick check, add `--pilot` and choose another path. This changes 128 pending expiry times after filling the real pool. Only the full test leaves expiry to the clock. This is an application limit test. Its intentional refusals and subsequent recovery are separate from the ordinary capacity measurement.

### Measure the shop change separately

Use the same packed SDK for both shops. A creates a cookie on the first save. B reserves the shelf on the first page view. Each process warms up with 160 visitors, then serves another 960. Three separate fixed-rate batches cover initial HTML, a native save and a signed navigation read of the saved record. The read requires the cookie received by that visitor. Every store must match the choices and action counts for all 1,120 visitors. The CPU figures cover the server processes. Each batch offers 320 requests/s with a limit of 64 active requests. This is a deliberately high share of new visitors, all of whom save a record.

```sh
node tests/production/first-cost.mjs --output .work/shelf-cost.json
```

Use `--pilot` for four small pairs per engine. The full run takes about 12 minutes for 16 balanced pairs per engine. Report the extra application cost separately. The comparison of the two SDKs uses identical app code on both sides.

## Prepare another architecture

Build a private Linux kit from the same two SDKs. This includes the default server, isolated executables and an offline controller. It excludes browser downloads, registry configuration, data and TLS keys. The optional Docker check streams a fresh test certificate to an ephemeral container without host mounts.

```sh
kit=.work/vessel-linux-x64.tar.gz
npm run pack:rehearsal -- --target linux-x64 --from "$previous" --output "$kit"
node tests/production/kit-docker.mjs --target linux-x64 --archive "$kit" --output .work/linux-x64-short.json
```

The short run rejects missing or changed files, then checks crashes, restore and two mixed-runtime rotations in each direction. Keep the archive and the separately recorded digest private. Follow the [native hardware instructions](../../../tests/production/PORTABLE.md) on the approved host. The short mode always records `nativeVerified: false`. An emulated or translated run cannot qualify x64.

To check the executable with snapshots disabled on a separate machine, prepare a second archive with `--compare live`. Run it with `--rehearse` and validate the returned file with `--expect live`. This checks both standalone releases at the same arrival rate for about 17 minutes. Run the ordinary and public kits separately.

For a separate platform comparison, pack a new archive with `--compare public` or `--compare shop`. This replaces the rollover fixture with the same two matched builds used in the fixed-rate comparison. A run takes about 35 minutes and cannot qualify a native target. The previous standalone host computes anonymous data live. The current one serves eligible snapshots. Both must bypass prerendering for the signed-in pair in each group of 16.

```sh
kit=.work/public-linux-arm64.tar.gz
npm run pack:rehearsal -- --target linux-arm64 --from "$previous" --compare public --output "$kit"
node tests/production/kit-docker.mjs --target linux-arm64 --archive "$kit" --output .work/public-linux-arm64.json
```

### Check a returned receipt

Retain the archive and its digest in the checkout that produced it. Run the following on that machine after a short check. Use the original local archive and only the result JSON from the operator.

```sh
kit=.work/vessel-linux-x64.tar.gz
node tests/production/check-portable.mjs --archive "$kit" --receipt .work/linux-x64-short.json --expect short
```

Choose the expected plan independently. Use `hours` for two full hours of non-certifying traffic, `native-x64` for the operator-confirmed x86 run, or `public`, `shop` and `live` for fixed-rate comparisons. The checker compares the original manifest, package and executable identities, process evidence, request counts and decisions. A complete comparison with a repeatable regression still fails. A short or translated rehearsal cannot clear the native requirement. Confirm the hardware and circumstances separately with the operator.
