# Prepare the private release kits

The two kits serve different purposes. A developer can start with the [offline starter](#give-a-tester-a-disconnected-standalone-starter). An operator needs the full four-archive test for native x64 evidence. Neither action connects to the registry or publishes a release.

## Give a tester a disconnected standalone starter

Use a local release checkout that still points at the measured commit. It must contain the candidate's `.work/npm-release` folder, both private preview archives, the original receipt and the populated npm cache used to build the release. Read the receipt digest from the preserved release record. Run the pack command from the checkout with the test tools.

```sh
candidate=/path/to/tested/checkout
kit="$candidate/.work/private-starter"
tools="$PWD/tests/production/starter"
node "$tools/pack.mjs" --checkout "$candidate" --output "$kit" --fingerprint "$receipt_sha256"
node "$kit/create.mjs" --check
```

Keep the kit private. It contains the compact installer, the runtime for each target and the exact public dependency tarballs pinned by the starter. It omits the npm cache index, account configuration and registry credentials. The [tester guide](starter/GUIDE.md) gets the SDK, Blood and runtime versions from the receipt.

For an end-to-end check, run the following from the measured checkout. Use Apple silicon for the browser test and the pinned local Docker images for Linux. The Linux commands build in a disconnected container and pass only the executable and six system libraries to the serving image. The client runs in a separate container. An x64 run under translation is a functional check.

```sh
cd "$candidate"
npm ci --prefix tests/production/postgres --ignore-scripts --offline
node "$tools/check.mjs" "$kit" mac
node "$tools/check.mjs" "$kit" arm64
node "$tools/check.mjs" "$kit" x64
```

Each run uses a new home directory. The macOS test runs the generated app with `npm run build` and `npm start`, adds a server import from the pinned `pg` fixture, then removes the import. It checks both runtime transitions and the restored executable hash. This checks module selection. Run the PostgreSQL suite separately to exercise a live database. The Linux checks run the executable selected by the automatic build with no Node installation.

Choose one of the following commands in the private kit. Both install, type check and build an app offline. Use a new directory each time.

- `node create.mjs --auto ../my-app` enables automatic selection. Run `npm start` in the project.
- `node create.mjs ../standalone-app` verifies the standalone subset explicitly. Run `./dist/standalone-app --host 127.0.0.1 --port 3000` in the project.

Keep data, logs and local binaries out of Git.

## Hand off all four native x64 checks together

Start in the checkout with the test tools. Point `candidate` at a single clean, packed checkout for all four archives. Keep a copy of each SDK's release receipt. Choose a new private output path for every attempt. This example uses the website lock as the prior release.

```sh
tools="$PWD/tests/production"
candidate=/path/to/tested/checkout
cd "$candidate"
folder=.work/phase2
sdk=$(node -p 'require("./examples/docs/package-lock.json").packages["node_modules/vessel-react"].version')
previous="$folder/baseline/vessel-react-$sdk.tgz"
kits="$folder/kits"
mkdir "$kits"
npm run pack:rehearsal -- --target linux-x64 --from "$previous" \
  --output "$kits/vessel-linux-x64.tar.gz"
for mix in shop live public
do
  npm run pack:rehearsal -- --target linux-x64 --from "$previous" \
    --compare "$mix" --output "$kits/vessel-linux-x64-$mix.tar.gz" || exit 1
done
node "$tools/bundle-x64.mjs" --kits "$kits" --output "$folder/transfer" \
  --previous "$folder/baseline/receipt.json" --current .work/npm-release/receipt.json
```

Keep the printed SHA-256 fingerprint and the original transfer directory. The [operator guide](X64.md) travels with the archives. Verify the fingerprint separately before opening the directory on native Linux. The command runs both full hours and all five performance comparisons in sequence. A measured regression keeps its failing exit code while the other comparisons finish. A missing result stops the run.

```sh
node run-x64.mjs --confirm-native-x64 --dir ../vessel-results
```

On the producer machine, use only the original kits for verification. Replace the final argument with the 64 hexadecimal digits from the bundle step.

```sh
node "$tools/check-x64.mjs" --kits .work/phase2/transfer \
  --dir /path/to/returned/vessel-results --fingerprint "$fingerprint"
```

The checker recomputes each result, verifies machine metadata and rejects overlapping measurements. Check the hardware identity separately with the operator. A checksum protects the file comparison. It cannot establish the processor that ran the tests. The browser, local upgrade, independent review and hosted checks still apply.

## Run the Vessel website from its executable

Use the packed SDK in an isolated copy of the website. The test leaves the website's public dependencies and deployed export alone. From a prepared checkout, run

```sh
node tests/production/site.mjs --browser --output .work/site.json
```

The test compiles the same pages for the regular server and an executable with `--no-prerender`. It checks the executable after copying it to an empty directory. It requests every published page as HTML and navigation data, verifies the two older redirects, and compares files with the build manifest. It checks the website on the default server separately. No analytics credentials enter either server.

The page embeds the hero drawing function as source. Standalone minifies that function. The report keeps separate hashes for each script and requires the rest of the document, all other pages and all navigation responses to match byte for byte. With `--browser`, the test holds back external scripts and compares the actual first frame in both a dark desktop view and a high DPI light mobile view before hydration. Both servers must match on every RGBA byte. The extra WebKit control compares two visits to the same executable before comparing the two servers. It records a possible one-level variation in a single color channel on the first visit. A second differing channel fails that control.

The browser checks use Chrome unless `VESSEL_TEST_BROWSER` selects Firefox or WebKit. Try the record picker, open a chart with a fragment, clear the fragment and load each page without JavaScript. The test checks browser errors and prevents off-site requests.

On Apple silicon with both pinned Docker images cached, add `--linux` to check the Linux ARM64 and x64 executables. Each application runs in a network-isolated container with six shared libraries and its executable. The HTTP client uses a second container on the first container's loopback interface. A translated result only establishes functional behavior.

To test an existing private pack, use `--stage /path/to/checkout/.work/npm-release` from the checkout with the site test. Check the receipt first in the original packer's checkout. The native manifests must match. Pick a new output file per run.

## Roll back the measured live executable

Use the checkout with the additional tests. Its private `.work/npm-release` must be byte-identical to the original stage. Preserve the full `live.json` produced by the [combined rehearsal](../../native/experiments/phase2/README.md#make-one-local-beta-decision-per-deployment-mode). Each command rebuilds both releases offline and checks them against that comparison. A pilot comparison, a different build, a snapshot or a new SDK will fail the identity checks.

### Show the measured live build

Run this from the checkout with the demo tools. Point `candidate` at a trusted local checkout that holds the original packed release. Use its original receipt digest. The demo verifies that release, the previous SDK and the comparison, then rebuilds the pair and checks both build identities before opening the browser. The copies of the SDK and runtime used to build the new executable come from the selected checkout. Existing apps and public versions stay unchanged.

```sh
candidate=/path/to/packed/checkout
d=/path/to/private/results
sdk=$(node -p 'require("./examples/docs/package-lock.json").packages["node_modules/vessel-react"].version')
previous="$d/baseline/vessel-react-$sdk.tgz"
live="$d/qualification/live.json"
npm run demo:production -- --from "$previous" --lose-reply \
  --checkout "$candidate" --fingerprint "$receipt_sha256" --comparison "$live"
```

Add `--verify --record "$d/watch.html" --output "$d/demo.json"` to run headlessly and save a walkthrough for both JavaScript settings. Use new filenames. The HTML includes the executable and comparison digests. A successful demo only confirms those interactions. The full rollout and performance checks still apply.

### Run a live rollout series

The [series runner](live-series.mjs) checks the exact SDKs, native runtime and live comparison first. It runs saves, Chrome, Firefox, WebKit and both short pilots in order. Add `--soak` for a further hour per direction. A browser failure stops the run before either long test. Each step uses the same [individual command](live-rollback.mjs) and keeps its own report. All app builds and traffic stay local.

```sh
d=/path/to/private/results
sdk=$(node -p 'require("./examples/docs/package-lock.json").packages["node_modules/vessel-react"].version')
previous="$d/baseline/vessel-react-$sdk.tgz"
live="$d/qualification/live.json"
run_vessel_live_series() {
  node tests/production/live-series.mjs --from "$previous" --comparison "$live" "$@"
}
run_vessel_live_series --plan --soak || exit 1
run_vessel_live_series --output "$d/live-quick" || exit 1
run_vessel_live_series --check "$d/live-quick" || exit 1
run_vessel_live_series --soak --output "$d/live-full" || exit 1
run_vessel_live_series --soak --check "$d/live-full" || exit 1
```

Use a new output directory each time. The full command repeats the short tests. For a single full rehearsal, skip the two quick commands. Use `--plan` to see the executable hash and the scheduled checks without starting an app. The [disk margin](../../native/experiments/phase2/README.md#make-one-local-beta-decision-per-deployment-mode) also applies here. Set the same browser cache variables as for the combined check.

A failed step leaves its completed files in place. Preserve the folder and start fresh after investigation. Only a complete series gets an `index.json` with the tool revision, versions, build IDs, executable hash and report digests. Keep logs outside that folder. `--check` verifies the digests, rebuilds each fixture and rechecks the saved trial without replaying traffic. It requires the same comparison and the same `--soak` setting. No series replaces a missing result from the combined test.

### Repeat the third write across 10,000 shelves

To investigate a save failure after rollback, run the larger version of the nine-step shelf test with the same inputs as the live demo. Use the checkout with the current test tools. The release checkout and original measurement stay unchanged. The test needs a new output filename and checks the available space before every step when `VESSEL_TEST_MIN_FREE_MIB` is set.

```sh
export VESSEL_TEST_MIN_FREE_MIB=3072
check_vessel_shelves() {
  node tests/production/live-rollback.mjs --mode saves --full \
    --from "$previous" --comparison "$live" \
    --checkout "$candidate" --fingerprint "$receipt_sha256" "$@"
}
check_vessel_shelves --output "$d/ten-thousand.json" || exit 1
check_vessel_shelves --check "$d/ten-thousand.json" || exit 1
```

Each step schedules 10,000 visits at 320/s with up to 64 in flight. Success requires 90,000 verified replies, 40,000 submissions and 40,000 ordered database changes, including a third change on each shelf after rollback. Four readiness probes are counted separately. This targeted test does not count toward a continuous hour. A report from the 512-shelf test cannot satisfy `--full`.

### Investigate one step

```sh
d=/path/to/private/results
sdk=$(node -p 'require("./examples/docs/package-lock.json").packages["node_modules/vessel-react"].version')
previous="$d/baseline/vessel-react-$sdk.tgz"
live="$d/qualification/live.json"
node tests/production/live-rollback.mjs --mode saves --from "$previous" \
  --comparison "$live" --output "$d/live-saves.json" || exit 1
node tests/production/live-rollback.mjs --mode saves --from "$previous" \
  --comparison "$live" --check "$d/live-saves.json" || exit 1

for direction in upgrade rollback
do
  for mode in pilot soak
  do
    file="$d/live-$direction-$mode.json"
    node tests/production/live-rollback.mjs --mode "$mode" --direction "$direction" \
      --from "$previous" --comparison "$live" --output "$file" || exit 1
    node tests/production/live-rollback.mjs --mode "$mode" --direction "$direction" \
      --from "$previous" --comparison "$live" --check "$file" || exit 1
  done
done

node tests/production/live-rollback.mjs --mode browser --from "$previous" \
  --comparison "$live" --output "$d/live-browser.json" || exit 1
node tests/production/live-rollback.mjs --mode browser --from "$previous" \
  --comparison "$live" --check "$d/live-browser.json"
```

- **Saves.** Reserve 512 private shelves on the previous server. Each visitor saves and removes a record on the executable, then repeats both operations on a freshly started previous server. The other server reads every change. The executable also restarts before checking the third write. Nine rounds at 128 requests/s must yield 4,608 verified responses, 2,048 actions, 2,048 SQLite changes in order and four successful startup probes. The checker counts submissions, forwards, executions and durable changes separately. An empty shelf alone cannot establish success.
- **Pilot.** Two rotations check the stores, all request counters and the release identities. The audit must reject this short run as hour-long evidence.
- **Browser.** The original Blood and Node server opens two tabs. The executable accepts a change and dies after committing it. One test delivers the response. A second loses it. Both run with and without browser JavaScript. With matching page titles, the test checks the embedded build ID in addition to visible state. To repeat on Firefox and WebKit, set `VESSEL_TEST_BROWSER` and `PLAYWRIGHT_BROWSERS_PATH` and use fresh output paths.
- **Soak.** Each direction runs for an hour at 320 requests/s with 10,000 synthetic sessions. Slot A stays online. Slot B starts and drains 120 times. With `--direction upgrade`, slot A is the previous regular server and B is the live executable. With `--direction rollback`, the live executable stays online instead. The receipt records each slot's version, engine and build. Each withdrawal waits for the in-flight form to finish. Keep each receipt separate and use the same direction to verify it.

The browser and repeat-save checks start on the previous server and require the standalone process in slot B. Pilots and full hours start on the live executable when the command omits a direction.

The saved browser report goes through the [same checks](browser-audit.mjs) as the combined matrix. The review counts every status, response, forwarded form, engine, readiness probe and committed account change. A lost reply must account for one extra dispatch to the standalone process, one missing engine header and one matching 502. Only the deliberate loss cases can include that response.

This is additional evidence for live rendering only. It cannot fill a missing result in the combined rehearsal. The original measurements and any blocked comparisons remain in force.

## Rehearse an upgrade of the existing website

Run this in the checkout containing the test. The separate candidate checkout supplies its original release receipt, packed SDK, target runtime and populated npm cache. Use the SHA-256 value from the original release record. The previous SDK must match the version and integrity in `examples/docs/package-lock.json`. The test uses the tracked site files in the test checkout. It leaves the working site and its lockfile untouched.

```sh
candidate=/path/to/packed/checkout
sdk=$(node -p 'require("./examples/docs/package-lock.json").packages["node_modules/vessel-react"].version')
previous="$candidate/.work/phase2/baseline/vessel-react-$sdk.tgz"
proof="$candidate/.work/phase2"
node tests/production/upgrade-site.mjs --checkout "$candidate" \
  --fingerprint "${RECEIPT_DIGEST:?set the original receipt SHA-256}" \
  --from "$previous" --browser --output "$proof/upgrade-chrome.json"
```

Use a new output name for each run. Chrome is the default. For Firefox and WebKit, set `VESSEL_TEST_BROWSER` and point `PLAYWRIGHT_BROWSERS_PATH` at the corresponding local cache. Omit `--browser` for the installation, builds and HTTP/2 checks alone. To retain the verified copy, add `--save-executable /path/to/new/file`. The report fingerprints both the original upgrade lock and a copy with the temporary registry address removed.

The test installs the published dependencies from their lockfile in a disposable directory. A loopback registry serves the real SDK archive and the installed React peer metadata. The test runs a normal exact-version upgrade with peer checks, closes the registry, and checks that every other dependency keeps its version and integrity. The temporary npm cache starts with only the required dependency tarballs. The test needs no credentials or internet access. It runs `vessel check --standalone` before replacing the previous build. It then verifies a live-only executable, clears the temporary vendor directory and generated files, and rebuilds the old release from its original lockfile. Both versions serve behind one local TLS proxy. With browser checks enabled, a reader opens Quick start, follows Data & forms on the executable and returns to Routing on the old server. The same journey runs with scripting disabled. The [shop rehearsal](../../native/experiments/phase2/README.md) covers mutations and interrupted writes.

## Check renderer diagnostics

Run `node tests/production/sqlite-log.mjs` to exercise both the Blood listener and direct Node with logging enabled and disabled. After building packages that include the change, add `--packed` to repeat the check against the staged regular SDK. Keep the SDK and native archives in `.work/npm-release`.

This fixture runs real SQLite operations in memory. It checks capacity, unique constraint and read-only failures, an unrelated exception, a subsequent save and an independent read of the action counters. Logs can carry a recognized name. Browser responses and request traces must omit it. A successful run does not determine why an earlier deployment returned 500.

## Investigate a shelf write failure

To identify whether a failed save reached the action counter or the shelf database, run the small fault drill with the same SDK archives as the rollout.

```sh
node tests/production/shop-errors.mjs --from "$previous"
node tests/production/uncertain.mjs --from "$previous"
```

The first command exercises a new shelf and the third change on an established shelf. The latter starts with a save and a removal. It rejects an action log insert, rejects a pick insert, limits the writer's SQLite page count, and disables the diagnostic store during a write failure. Each case must fail the client request, preserve prior state, then accept a different record. Both databases must pass integrity checks. The second command covers account failures and unacknowledged commits. Use disposable databases. The page limit applies inside SQLite and does not fill the computer's disk.

If a reply fails validation, inspect the `Unverified workload` record before the temporary stores are removed. The client submissions, forwarded POSTs, execution rows, account journal and shop changes are separate counts. A missing count is unknown. `readErrors` records numeric SQLite results from the audit, or null when unavailable. These codes describe the later read. Only an instrumented request can supply its original failure code.

For a pending shelf request, `shelfState` compares all changes for that shelf and its current picks against the confirmed history. `unchanged` matches that history. `applied` includes exactly one additional expected change. `inconsistent` requires investigation. A missing state means the inspector could not establish an outcome. Never replay the POST based on this record. Every unverified response still fails the run.

Ordinary failed batches now include execution and effect totals when a shelf submission is unresolved. The diagnostic fixture also records a scheduled index, stage and numeric SQLite code if the secondary database accepts writes. The absence of a marker cannot prove success. Do not retry a failed or ambiguous POST. Reconcile the store first. The instrumented build has a different executable hash and cannot qualify the release.

## Check the descriptor counts at equal concurrency

Use a finished public-page comparison with the same two packages. The script verifies the original comparison first. For the default server this diagnostic builds only the regular app. It checks both packed SDK hashes and regular build IDs against the measured pair. The connection test uses no database. Its only requests are an anonymous health check and `/notes` reads.

```sh
sdk=$(node -p 'require("./examples/docs/package-lock.json").packages["node_modules/vessel-react"].version')
previous=".work/phase2/baseline/vessel-react-$sdk.tgz"
source=.work/beta/mixed/final-blood-public.json
node tests/production/connections.mjs --from "$previous" --comparison "$source" \
  --cycles 4 --output .work/connections.json
node tests/production/connections.mjs --from "$previous" --comparison "$source" \
  --cycles 4 --check .work/connections.json
```

Each cycle checks 1, 4, 8, 16 and 32 upstream connections. Launch order alternates. The proxy makes a batch of public reads, a signed-in batch, then another public batch. Both HTML and navigation responses must match the visitor and build. The test counts descriptors for the listener and renderer separately. It checks that the pool is empty after cooldown, that process IDs stay fixed and that idle counts return to their starting values.

The default public comparison also records descriptors per process during its existing samples after warmup, at the end and after cooldown. Each sample identifies the listener and its renderer children. The report shows the count of launches where the listener's increase equals cached proxy connections plus the renderer increase, with at most one renderer link per connection. This checks the observed counts against the model above. The raw process totals still decide regressions. Older reports without per-process counts keep the original output.

A matching count with a fixed pool can explain why a larger pool costs more. It does not explain why a release needed more connections at a fixed arrival rate. Keep the original performance decision and investigate that separately.

## Check a tooling change against the packed compiler

Use two trusted local manifests with the same native runtime pins. Keep the matching installer and SDK archives beside each manifest. The test verifies the SHA-512 digests, extracts the packages in separate temporary directories and builds the starter, the documentation's native form, the action shop and the Vessel website. Both versions use the checkout's React and compiler dependencies.

```sh
node tests/production/linked-outputs.mjs \
  "$previousStage/manifest.json" "$candidateStage/manifest.json" .work/linked-output.json
```

The check compares the linked V8 program, route table, notices, asset paths, raw and compressed bytes and each page's initial JavaScript bytes. The preferences example must remain HTML with zero initial JavaScript. The website prints the SDK version in its generator tag. For different versions, two additional builds change just that field in temporary package copies. Both must reproduce the opposite build exactly, including every asset. The report keeps both original readings.

Use this when a tooling change should leave production output unchanged. Run the clean install, signed executable and rollout tests separately. This comparison uses live rendering, starts no server and cannot qualify a release.
