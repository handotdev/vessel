# Vessel full-stack release checklist

Use the regular build for the first public full-stack release. Keep standalone experimental. Reserve a general availability claim for a release that also passes the operating checks below.

## What to ship

| App | Build and run | Contract |
| --- | --- | --- |
| Full-stack app | `npm run build` then `npm start` | Blood handles HTTP on supported targets. Node.js executes React, loaders, actions and API routes. Ship the build, production dependencies, manifest and runtime files. |
| Direct Node listener | Same build, then `npm start -- --engine node` | Same application and npm packages. Use this for larger configured limits, other Node hosts or deployments that require a Node HTTP server. |
| Public static content | `npm run export` | Serve `dist/` with a static host. No request-time execution. |
| Self-contained executable | `npm run build -- --standalone` | Opt in to embedded V8 and a limited Node API surface. Run the emitted executable on its target platform. Check [supported features](framework.md#standalone-runtime) first. |

Do not silently change targets. A successful link cannot tell us about runtime files, dynamic package behavior, host timeouts or the application's deployment policy. Use the [regular server](framework.md#deploy-a-full-stack-app) when unsure.

## Local beta gate for each release candidate

1. Preserve the previous locked SDK, its runtime tarballs and the candidate receipt. Verify both manifests and run the [packed installation checks](#reproduce-locally).
2. Run [the production rehearsal](../../native/experiments/phase2/README.md) with `--from`. Require every browser and both directions of rollover, plus the [restore drill](../../native/experiments/phase2/OPERATIONS.md). Confirm both pre-commit and post-commit worker exits and check the operation journal.
3. Run `npm run test:rehearsal:long` with the previous package and a fresh output directory. Add `--mixed` for upgrades that change engines. Require complete, separate soaks and investigate every repeatable cost increase over 5%. Stop on lost changes, private data in another session, automatic POST replays, extra committed effects, unexpected errors, accumulating resources or a failed alert.
4. Verify the real driver and supported deployment settings for the ordinary server. For the executable, check routing parity, build diagnostics, the isolated filesystem and all native targets separately. Report translation explicitly. The archived alpha.2 and QuickJS runs count only for those versions.
5. Keep the beta decisions separate. Local success does not establish native x64 coverage, independent review or a canary on the intended infrastructure. Keep the alpha designation pending those checks.

### Check standalone without hiding the cost of snapshots

Use the [combined rehearsal](../../native/experiments/phase2/README.md#make-one-local-beta-decision-per-deployment-mode) with a recorded private pack. Read each mode in `verdict.json`. A live-only result applies to apps that render every request at runtime. For apps with `prerender = true`, build with `--standalone --no-prerender` to apply that constraint. Require the snapshot comparison before including public snapshots in a beta claim.

Run `npm run test:standalone:package` on each supported builder. From the trusted project, use `vessel verify <copy> --target <platform> --json`. Compare the SHA-256 on the target before starting the executable. The local check compares bytes with the build output. It cannot prove a publisher’s identity or that the destination has the required system libraries. Preserve the existing release name and npm tags until the required evidence and approval are available.

### Check all performance findings against one release

Start in a trusted checkout of the review tools. Set `candidate` to the clean checkout that produced the archives. Set `RECEIPT_DIGEST` to the original release receipt SHA-256 and `previous` to the prior SDK archive. Use the same candidate and machine for the [combined rehearsal and live upgrade series](../../native/experiments/phase2/README.md), [storefront budget](../../tests/production/storefront/README.md) and [PostgreSQL checks](../../native/experiments/phase2/OPERATIONS.md). Finish one benchmark before starting the next. Save the full reports, including failed comparisons. Pilots do not count.

```sh
node tests/production/performance.mjs --checkout "$candidate" \
  --receipt "$RECEIPT_DIGEST" --from "$previous" \
  --rollout "$grid" --live "$live_series" --storefront "$storefront" \
  --postgres "$pg_comparison" --retention "$pg_retention" \
  --output "$candidate/.work/performance.json"
```

For [paired form timing](../../tests/production/storefront/README.md#check-cart-latency-in-both-launch-orders), run the full cart comparison separately. Add `--forms "$forms"` to include its report on both the initial review and replay. The form check compares successful saves and validation errors separately. It also checks startup and shutdown in both launch orders. A review without this extra input covers form behavior and mixed workloads only.

The [timeline check](../../tests/production/performance-windows.mjs) compares the recorded wall times across reports. It covers shop first visits, warmups and measured requests. It rejects overlapping work, even if each driver accepted its own timings. Two intervals may share an endpoint. Keep the host free of other load during setup and idle checks. These files cannot establish whether an unrelated process ran at the same time.

The review replays the original burst of 288 attempts on each fresh process from the saved samples. Read the `completed` section alongside the overall overload timings. It reports the number of HTTP 200 responses, successful reads per second, server CPU per success and p50, p95 and p99 of successful reads. Rate uses the full burst duration. CPU includes the work of refusing requests. A fast 503 cannot improve the count of completed reads. The same 5% rule applies to each measure, including both launch orders and at least three quarters of the pairs. Keep the original decision if you use these tools on a previously measured package. The new report has format 2.

Pass directories for the rollout, live series with `--soak` and storefront budget. Pass files from the full PostgreSQL `--compare` and `--retention` runs. Keep the original packages, offline caches, PostgreSQL fixture dependencies and build tools available. The memory test adds a sampler to both applications. The review rebuilds all four PostgreSQL apps offline and checks the build ID for each specific fixture. Both tests must use identical SDK versions and archive digests. Replace `--output` with `--check` to run the underlying verifiers again and compare with the saved decision.

An exit of 2 means incomplete or invalid evidence. An exit of 1 with a verified report means at least one mode has a blocking finding. A zero exit leaves the beta unverified pending external checks. Review the watch list even then. The default server carries the PostgreSQL and Blood + Node storefront findings. Both standalone modes carry the standalone storefront findings. The live decision still requires its own comparison and both hour-long transitions. Keep private results outside Git.

## P0 - Before publishing a full-stack alpha

1. **Verify the exact packages.** Require [package checks](../../.github/workflows/release-checks.yml) on Linux x64, Linux ARM64 and Apple silicon. Confirm the generator on Node 24 and 26, plus the release suite on the pinned Node 22 version. The native jobs must verify the same receipt as the packer. Review the three lockfile audits, the native inventory and any conditional advisory checks on each target. Stop on mismatched bytes, unexplained findings or skipped required jobs.
2. **Deploy a private canary behind the intended proxy.** Set the public `VESSEL_ORIGIN`, constrain forwarded hosts, use a non-root process and persist data outside the image. Check anonymous and signed-in reads from two sessions, rejected unauthorized writes, a valid write, a duplicate retry and a stale write. Verify private data stays out of shared reads, assets and logs. Test both HTML and client navigation.
3. **Exercise failure and recovery.** Through the real proxy, check a no-script form, a multipart upload, a rejected oversize request, a streamed shell, a cancelled stream and the next successful request. Record the effective limits and time to first byte. Check for buffering and premature disconnects. A raw client can see a connection close when the native listener rejects a body before the renderer.
4. **Rehearse rollback.** Keep the previous image and hashed assets available. Open a page on release A, deploy B, navigate and submit once from the original tab. Drain A with a write in flight, then roll back. Require a single committed write, readable data in both versions, a usable page and closed pool connections. Use backward-compatible schema changes throughout.
5. **Align the launch materials.** Use the approved public versions, matching starter lock and published runtime digests. Run the documented examples against the candidate. Verify the website's pinned version and starter download separately. Keep the alpha label and deployment restrictions visible.

An emulator or local loopback run is useful evidence. Neither clears the hosted or staging checks. See [release prerequisites and publishing](README.md#release-prerequisites) before merging to a branch that publishes automatically.

## Reproduce locally

Use a clean checkout, the pinned CI Node version, npm 10 and Chrome. These commands build and test private previews. They do not publish.

```sh
set -e
npm ci --ignore-scripts --include=dev --include=optional
npm run test:checkout
npm run test:npm -- --browser
bash .github/scripts/audit-release.sh
node .github/scripts/native-inventory.mjs --audit
node standalone/tests/payload-sanitizer.mjs
node tests/dev-overlay.mjs --packed
node tests/server-limits.mjs
node tests/shutdown.mjs --packed
node tests/native-supervisor.mjs --packed
node tests/prerender.mjs --packed --browser
node tests/prerender-archive.mjs --packed
node tests/standalone-routing.mjs --browser
node tests/standalone-routing.mjs --linux
node tests/prerender-docs.mjs --browser
node tests/delivery-demo.mjs --packed
node tests/uploads.mjs --browser
node tests/stream-pages.mjs --browser
node tests/forms.mjs --packed --browser
node tests/shop-actions.mjs --packed --browser
node tests/rollout.mjs
node tools/docs-test.mjs --packed
```

- Repeat the upload, streaming and rollout browser checks with `VESSEL_TEST_BROWSER=firefox` and `VESSEL_TEST_BROWSER=webkit` where the matching Playwright browsers are installed. The rollout test uses a local HTTP proxy, two separately compiled versions, SQLite and fixture sessions. It keeps hashed assets from both builds available.
- To rehearse a change of SDK, save the `vessel-react` archive from the [website lockfile](../../examples/docs/package-lock.json) as `.work/website.tgz`, as in the [release checks](../../.github/workflows/release-checks.yml). Run `node tests/rollout.mjs --from .work/website.tgz`. The test checks the archive against the lockfile before extracting it. One anonymous tab visits a live page, navigates to two prerendered guides after the upgrade and returns to live rendering after rollback. Another tab saves a record across the upgrade. A second user's write must finish while the new server shuts down.
- Keep the previous runtime archive beside `.work/website.tgz`. Read the filename from the locked SDK with `node --input-type=module -e 'import { websiteRuntimeName } from "./tests/test-sdk.mjs"; console.log(websiteRuntimeName(".work/website.tgz",process.platform+"-"+process.arch))'`. Run `node tests/production.mjs --browser --from .work/website.tgz` to exercise real version changes and worker loss in both directions. The Linux browser job checks both a pair of current builds and the upgrade from the locked version. A current runtime cannot stand in for an older runtime pin.
- With Docker running, use `node tests/starter-container.mjs` for the generated image. Run `node tests/linux-runtime.mjs` with both architectures of the pinned image available locally. It disables pulls and network access. `VESSEL_TEST_IMAGE` can select another installed test image. Record the actual version and any emulation.
- Optionally run `node tests/delivery-proxy.mjs` after packing. It needs Docker, OpenSSL, tar and local copies of the [starter's Node image](template/Dockerfile.vercel) and the [pinned nginx image](../../tests/delivery-proxy.mjs) for the host architecture. It shares a loopback network between two unprivileged containers, opens no host ports and trusts a temporary certificate only in the test client. It exercises default Vessel and direct Node over HTTP/2 with a 128 KiB body limit and response buffering off. Check your deployment separately with its own proxy, timeouts, storage and certificates.
- For a local staging rehearsal, run `node tests/delivery-proxy.mjs --staging --from .work/website.tgz` with the SDK pinned by the website. Add `--pull` to download both pinned images. The test creates a private Docker network, checks TLS and host filtering across separate nginx and app containers, and measures delivery of the React shell. It keeps an HTTP/2 session open across the SDK upgrade, a renderer crash and rollback. Both versions read the same disposable database outside the application directories. The test removes its containers and network on exit.
- On a managed host, check whether disconnects reach the renderer. For example, Vercel’s Container preset can keep a stream open after its client leaves. Use a deadline on expensive work and verify cleanup on the deployed URL. Test disconnect propagation behind a proxy that supports it before relying on automatic cancellation.
- Keep the commit, manifest, receipt, audit output, platform, proxy settings and redacted canary results together. Never publish the private installers.

## P1 - Before recommending general availability

| Area | Required evidence |
| --- | --- |
| Network boundary | Independent review of Blood's HTTP parsing and proxy integration for the supported deployment topology. Retain the trusted proxy requirement. |
| Data and identity | A real production driver, migrations, expiring sessions, transactional writes and reconnect recovery under concurrent load. Share invalidation or revision updates across replicas. Check cache freshness after edits and failover. |
| Operations | A sustained test through the intended proxy on more than one replica. Budget latency, memory, open connections, cancellations, errors and drain time against an explicit workload. Verify alerts with a failure and a successful recovery. |
| Support | Publish the tested OS and Node matrix, upgrade and rollback steps, issue intake and a process for handling runtime dependency updates. |

## P2 - Revisit standalone independently

Keep npm compatibility explicit. Browser packages are bundled normally. Portable server packages can link into V8. Native Node addons, runtime filesystem assumptions and unsupported Node APIs need the regular server. A small SQLite demo proves one driver path.

Before promoting standalone, require production V8 validation beyond the retained QuickJS harness, a supported package matrix, and equivalent or explicitly scoped behavior for routing, errors, uploads, streaming SSR, shutdown, logs and resource limits. Verify each shipped native target. Consider a single default only when representative apps run unchanged and deployment diagnostics explain every supported exception.
