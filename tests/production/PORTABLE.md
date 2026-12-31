# Vessel native Linux rehearsal

Use a clean, private Linux machine with glibc, a local writable temporary directory, Node 22.24.0, OpenSSL, getconf and /proc. Use an ordinary account with at least 1024 descriptors. No npm install, network service or credentials are needed. Keep the archive private. It contains unreleased software.

Compare the archive digest with the one supplied separately before extracting. Run these commands from the directory containing the archive. Use the actual filename for another target. Choose a fresh output name in an existing writable directory outside the kit. The runner checks the destination before starting traffic and refuses to overwrite an earlier result.

```sh
sha256sum -c vessel-linux-x64.tar.gz.sha256
tar -xzf vessel-linux-x64.tar.gz
cd vessel
node tests/production/portable.mjs --rehearse --output ../rehearsal.json
```

The short run checks every file, kills test workers at both SQLite commit barriers, restores active and pending shelves and races two writes on separate replicas. It cuts the very first save before and after commit on all four runtime pairings. It also checks duplicate submissions, expiration, storage refusal and the pending session limit. It starts both replicas on a locked database and checks the first 160 visits and two bursts at 320 requests per second on each pairing. It holds a writer lock for 1.7 seconds on the shop and the account ledger for each package and each engine. Queued saves must finish once, unrelated reads must return the previous state and longer holds must refuse new writes without effects. It then alternates runtimes under traffic in both directions. The result always has `nativeVerified: false`. A translated rehearsal can never certify native x64.

For full-duration evidence in a Linux ARM64 VM, run `--rehearse --soak` or add `--soak` to the local `kit-docker.mjs` command with the ARM64 kit. This runs the same two hours of traffic and applies the same accounting checks. The receipt still says `nativeVerified: false`. The Docker rehearsal uses disposable, memory-backed files and cannot measure disk durability.

On a confirmed native x86-64 Linux host, leave the machine awake with two hours free of other load. Verify the host with its operator first. The script rejects known translation markers. Their absence alone cannot establish the hardware type.

```sh
node tests/production/portable.mjs --confirm-native-x64 --output ../native-x64.json
```

The long run uses the same candidate SDK on both sides of 120 rollout and rollback cycles per runtime. Each runtime opens 10,000 synthetic shelves through the TLS proxy, then runs a separate warmup and an hour of continuous traffic at 320 requests per second. The fault and restore checks start from the previous release. Keep the output, exit code and original archive digest together. Reject partial results, any failed assertion, a suspended host or an ambiguous CPU type.

The controller and default server use Node. Each standalone server runs from a directory containing only its executable with PATH set to an absent directory. The kit tests these packaged binaries on the host. Registry installation, browsers, production infrastructure and independent review have their own checks.

The timed runs withdraw a replica while a real native POST is awaiting its response. Every selected form must finish successfully. Inspect `outcome.observations` for the retiring server and the completed form. `outcome.measured.tails` separates dispatch delay and service for the slowest observed requests.

## Comparison-only archives

An archive packed with `--compare public` or `--compare shop` contains two matched builds of one fixture. On these archives `--rehearse` runs 16 release pairs per engine at 800 requests/s, taking about 35 minutes. It records every pair in `measurements`, including repeatable increases that cause a failing exit. These archives reject `--soak` and `--confirm-native-x64`. Use the ordinary kit for fault, restore and native checks. Only extract one kit per directory.

The separate `--compare live` archive uses the same page as `--compare public`. Only the new executable is built with `--no-prerender`. Both standalone servers render every request. It takes about 17 minutes to measure 16 pairs with `--rehearse`. This result cannot stand in for either the snapshot comparison or the hardware check. Return it for verification with `--expect live`.

## Investigate a result

On a public comparison kit, add `--diagnose blood` or `--diagnose standalone` to `--rehearse`. A local Docker test accepts the same option. Give each run a new output file. The first 16 pairs compare the previous and current packages. The next 16 launch the same candidate twice. Both record handler times and the rest of each signed-in round trip while keeping the proxy, launch order and content checks. The receipt contains `probes` and always says `qualifies: false`. Keep the original comparison. A successful diagnostic means both probes completed.

Return the receipt JSON, archive digest and operator's notes on the host and load to the person who prepared the archive. They can check the ordinary, two-hour and comparison reports against the original archive with `check-portable.mjs`. The diagnostic plan cannot substitute for one of those checks.
