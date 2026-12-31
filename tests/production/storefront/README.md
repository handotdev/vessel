# Compare a server-rendered storefront

This local diagnostic follows the [Field Supply workload](https://github.com/Atharvsinh-codez/react-framework-benchmarks/blob/main/docs/methodology.md) with an independent Vessel fixture and load driver. It compares two Vessel packages on one host. Do not compare the resulting numbers with a different machine or use them as a cross-framework ranking.

Use the [release preparation steps](../../../native/experiments/phase2/README.md#prepare-a-checkout) and put the prior SDK and runtime archive next to one another. Both SHA-512 pins are checked before use. Start with a short pilot. Use a new output path each time.

The comparison checks the compiled controls before launching the browser or sending load. If it reports that a layout must isolate Counter, include the [shared layout change](https://github.com/handotdev/vessel/pull/57) in the candidate and rebuild. The page pilot alone cannot qualify the layout. The full run still verifies the scripts and inline state delivered to the browser.

```sh
sdk=$(node -p 'require("./examples/docs/package-lock.json").packages["node_modules/vessel-react"].version')
previous=".work/phase2/baseline/vessel-react-$sdk.tgz"
node tests/production/storefront/run.mjs --from "$previous" --position page --pilot --output .work/store-pilot.json
node tests/production/storefront/run.mjs --from "$previous" --position layout --output .work/store-layout.json
node tests/production/storefront/run.mjs --from "$previous" --position page --output .work/store-page.json
node tests/production/storefront/run.mjs --check .work/store-layout.json --from "$previous"
```

The browser check defaults to Chrome. Set `VESSEL_TEST_BROWSER=firefox` or `VESSEL_TEST_BROWSER=webkit` to use a locally installed Playwright browser. WebKit hides the server header on a native form redirect. For that browser, the test sends forms through a private TLS proxy, checks the responding engine and counts every forwarded POST. It also verifies the redirect target and the following GET in the browser. Timed requests connect directly to the server on every browser setting.

Each full invocation takes about 16 minutes. Run on AC power with no competing benchmarks. Keep the logs, source commit and complete reports. A pilot cannot pass the saved comparison check. Incomplete runs do not establish performance. The check recalculates reported summaries and consistency checks from the saved window metrics. It cannot authenticate a report or replace the [fixed-rate release test](../../../native/experiments/phase2/README.md#make-one-local-beta-decision-per-deployment-mode).

On each release candidate, rerun both placements against the current published package. Save the two JSON files with the commit and package receipts. With `--check`, supplying `--from` also rebuilds both versions offline and matches the original host, executable, source, flags and route outputs. Run this check in the original environment with the same packages. Omitting `--from` checks the recorded measurements and counts alone.

Look for `Route p95 ms` in the output. Each row compares the median of the three window p95s in both orders for one client count, server and kind of request. A slowdown over 5% in both orders also returns a nonzero exit when it affects just one kind of request. This can catch a slower signed-in page even if most traffic goes to a faster catalog. Inspect both orders, repeat unexpected changes and keep the original evidence. Do not combine percentiles across routes.

## Check the browser cost on a change

With the two packages prepared as above, run `node tests/production/storefront/payload.mjs --from "$previous"`. This skips load generation. It builds the same four routes with the counter in the layout, in each page and removed entirely. It checks a real click, the requested scripts, initial JS bytes with gzip accepted and inline data. A shared counter must use the same script set on all four routes. The plain variant must load zero scripts, including on a failed form submission. It exercises valid and invalid saves with scripting enabled and disabled.

The check requires the shared layout optimization. It does not qualify timing, memory or the full rollout.

## Check the storefront before a release

Use one clean, packed checkout with a verified release receipt, the previous release archives and support for both counter positions. Set `RECEIPT_DIGEST` to the SHA-256 saved when packing. Choose a fresh directory and keep the machine awake for about 45 minutes.

```sh
node tests/production/storefront/budget.mjs --from "$previous" --output .work/storefront
node tests/production/storefront/budget.mjs --from "$previous" --check .work/storefront
```

The first command runs the layout and page comparisons, then two equal-work memory tests at 48 clients with the counter in the layout. It keeps every completed report even if a comparison finds a regression. Both commands rebuild the apps, verify the release receipt and check the four reports against one another. They reject pilots, mixed commits, mismatched hosts and overlapping samples.

Read `budget.json` for browser bytes, the two runtimes' individual results and the exact metrics to investigate. A nonzero exit with a complete and verified budget means at least one metric exceeded the limits below. A missing or invalid budget cannot pass. Keep the printed digest alongside the release evidence. This check covers the storefront. Run the fixed-rate rollout and recovery tests separately.

## Check cart latency in both launch orders

The read test submits forms once per build for correctness. Use this separate comparison to tell whether saves got slower. Run from a trusted checkout of these tools. Set `candidate` to the clean checkout holding the packed release. Keep the original receipt digest and public SDK archive.

```sh
node tests/production/storefront/forms.mjs --checkout "$candidate" \
  --receipt "$RECEIPT_DIGEST" --from "$previous" --output .work/forms.json
node tests/production/storefront/forms.mjs --checkout "$candidate" \
  --receipt "$RECEIPT_DIGEST" --from "$previous" --check .work/forms.json
```

- Compare the page and shared layout on each engine. Each uses 16 fresh process pairs, eight in each order. Each process warms up with 100 submissions and runs three windows of 400. Altogether the full run checks 153,600 timed submissions, 12,800 warmups and 83,200 redirect GETs.
- A single client alternates valid and invalid changes. Success timing includes the 303 and the following GET. A rejected form measures its 422 reply. After each response, verify the quantity in SQLite and in the page. Keep validation time separate from the HTTP latency.
- Take the median of the three window percentiles for each process. Check p50, p95 and p99 separately for success and validation. Report worker readiness, shutdown and server CPU per timed submission including redirects. If any measured process uses fewer than ten Linux scheduler ticks, flag CPU resolution and skip the CPU ratio for that group.
- A cost increase above 5% in at least 12 of 16 pairs that also exceeds 5% in both launch-order medians blocks that runtime. Review other median increases above 5% on the watch list. A finding returns 1 with a complete report. Invalid evidence returns 2.
- Add `--pilot` to both commands for a short check. Use another filename. The [performance review](../../../tools/npm/RELEASE-READINESS.md#check-all-performance-findings-against-one-release) accepts only a full comparison and verifies it against the same checkout, machine and receipt.

## Check memory after equal work

A faster runtime completes more reads in a timed test. Use this separate diagnostic to compare the same number of reads, keeping the process alive for 16 seconds after closing every client. It records resident memory and open descriptors at startup, after each wave and five times during the idle period. It does not force garbage collection.

```sh
node tests/production/storefront/retention.mjs --from "$previous" --engine blood --clients 48 --output .work/store-memory.json
node tests/production/storefront/retention.mjs --from "$previous" --check .work/store-memory.json
```

Choose `blood` or `standalone`, `--clients 1`, `12` or `48` and `--position layout` or `page`. The defaults are Blood + Node, 48 clients and the shared layout. A run uses eight fresh servers in four pairs with both orders represented twice. Each process makes 200 warmup reads per client and five measured waves. At 48 clients that gives 384,000 measured reads per process. Every client completes whole cycles of the same five routes.

The report separates the median paired percentage from the medians for each order. Startup, end of load and 16-second readings are checked independently. A rise over 5% in memory or descriptor counts returns a nonzero exit if it affects both order medians or at least three of the four pairs. The second rule catches repeated increases even when an unusually high control skews one order. Save the report even if it flags a regression. The second command rebuilds the fixture from the same packages, checks the clocks, counts, process continuity and route mix, and recomputes the alerts. An elevated resident set alone cannot establish a memory leak.

## What is measured

- A is the locked prior package. B is the local pack. Both run the same routes with live loaders on the regular Blood listener with Node and on a separate Blood and V8 executable. The executable has a private working directory with one binary and an empty executable search path. No snapshots or page response cache are allowed. The test uses a single local SQLite database in WAL mode and full synchronization.
- Use `--position page` for a control in each route or `--position layout` for a shared control. The layout comparison requires the layout hydration change in #57. Both modes require the candidate to isolate the control and verify the payload budget. On cold browser visits verify all scripts and click the button. Count external scripts with gzip accepted, the raw HTML body and inline state separately. Inline state is already part of HTML. Also verify all 2,000 rows over 100 pages, six searches, two valid accounts, invalid and missing cookies. Change and restore a product and one username while both the database and application are running.
- Validate the cart with JavaScript enabled and disabled. Time writes separately, including the redirect GET after success. For each build send 20 warmups then 600 submissions, half invalid. Check status, HTML and the stored quantity for each. The fixture has synthetic sessions and one shared test cart. It is not an authentication example.
- Each cell uses a new server. Wait two seconds after the catalog probe, warm for two seconds, then record three consecutive ten-second windows. Repeat in reverse order. Send one request at a time per HTTP/1.1 keep-alive client on loopback with identity encoding and a five-second timeout. The 200-step cycle contains 100 catalog, 40 search, 20 signed-in, 20 anonymous and 20 cart reads. Offsets spread clients across the sequence. Each reply must be complete, come from the chosen runtime, and include the expected route content. A stalled client reduces offered load.
- Group each request by its start window. Count final in-flight requests in that window's elapsed time. Record time to response headers and full response latency, nearest-rank percentiles and actual route counts. Report medians across the three windows. Each runtime gets its own two paired changes, A then B and B then A. A cost increase or throughput drop above 5% in both orders triggers an investigation and a nonzero exit on a full run. Recheck on the final commit.
- CPU covers the whole server tree around the measured batch. It excludes Chrome, the meter and load workers. Report RSS and descriptors at idle, under load and two seconds afterward. Memory and descriptors at two seconds are a snapshot. Use the separate retention drill for leak checks. Read, warmup, form and redirect counts exclude browser visits, readiness and preflight checks.
