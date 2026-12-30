# Compare a server-rendered storefront

This local diagnostic follows the [Field Supply workload](https://github.com/Atharvsinh-codez/react-framework-benchmarks/blob/main/docs/methodology.md) with an independent Vessel fixture and load driver. It compares two Vessel packages on one host. Do not compare the resulting numbers with a different machine or use them as a cross-framework ranking.

Use the [release preparation steps](../../../native/experiments/phase2/README.md#prepare-a-checkout) and put the prior SDK and runtime archive next to one another. Both SHA-512 pins are checked before use. Start with a short pilot. Use a new output path each time.

```sh
sdk=$(node -p 'require("./examples/docs/package-lock.json").packages["node_modules/vessel-react"].version')
previous=".work/phase2/baseline/vessel-react-$sdk.tgz"
node tests/production/storefront/run.mjs --from "$previous" --position page --pilot --output .work/store-pilot.json
node tests/production/storefront/run.mjs --from "$previous" --position layout --output .work/store-layout.json
node tests/production/storefront/run.mjs --from "$previous" --position page --output .work/store-page.json
node tests/production/storefront/run.mjs --check .work/store-layout.json --from "$previous"
```

Each full invocation takes about 16 minutes. Run on AC power with no competing benchmarks. Keep the logs, source commit and complete reports. A pilot cannot pass the saved comparison check. Incomplete runs do not establish performance. The check recalculates reported summaries and consistency checks from the saved window metrics. It cannot authenticate a report or replace the [fixed-rate release test](../../../native/experiments/phase2/README.md#make-one-local-beta-decision-per-deployment-mode).

On each release candidate, rerun both placements against the current published package. Save the two JSON files with the commit and package receipts. With `--check`, supplying `--from` also rebuilds both versions offline and matches the original host, executable, source, flags and route outputs. Run this check in the original environment with the same packages. Omitting `--from` checks the recorded measurements and counts alone.

Look for `Route p95 ms` in the output. Each row compares the median of the three window p95s in both orders for one client count, server and kind of request. A slowdown over 5% in both orders also returns a nonzero exit when it affects just one kind of request. This can catch a slower signed-in page even if most traffic goes to a faster catalog. Inspect both orders, repeat unexpected changes and keep the original evidence. Do not combine percentiles across routes.

## What is measured

- A is the locked prior package. B is the local pack. Both run the same routes with live loaders on the regular Blood listener with Node and on a separate Blood and V8 executable. The executable has a private working directory with one binary and an empty executable search path. No snapshots or page response cache are allowed. The test uses a single local SQLite database in WAL mode and full synchronization.
- Use `--position page` for a control in each route or `--position layout` for a shared control. The layout comparison requires the layout hydration change in #57. Both modes require the candidate to isolate the control and verify the payload budget. On cold browser visits verify all scripts and click the button. Count external scripts with gzip accepted, the raw HTML body and inline state separately. Inline state is already part of HTML. Also verify all 2,000 rows over 100 pages, six searches, two valid accounts, invalid and missing cookies. Change and restore a product and one username while both the database and application are running.
- Validate the cart with JavaScript enabled and disabled. Time writes separately, including the redirect GET after success. For each build send 20 warmups then 600 submissions, half invalid. Check status, HTML and the stored quantity for each. The fixture has synthetic sessions and one shared test cart. It is not an authentication example.
- Each cell uses a new server. Wait two seconds after the catalog probe, warm for two seconds, then record three consecutive ten-second windows. Repeat in reverse order. Send one request at a time per HTTP/1.1 keep-alive client on loopback with identity encoding and a five-second timeout. The 200-step cycle contains 100 catalog, 40 search, 20 signed-in, 20 anonymous and 20 cart reads. Offsets spread clients across the sequence. Each reply must be complete, come from the chosen runtime, and include the expected route content. A stalled client reduces offered load.
- Group each request by its start window. Count final in-flight requests in that window's elapsed time. Record time to response headers and full response latency, nearest-rank percentiles and actual route counts. Report medians across the three windows. Each runtime gets its own two paired changes, A then B and B then A. A cost increase or throughput drop above 5% in both orders triggers an investigation and a nonzero exit on a full run. Recheck on the final commit.
- CPU covers the whole server tree around the measured batch. It excludes Chrome, the meter and load workers. Report RSS and descriptors at idle, under load and two seconds afterward. Memory and descriptors at two seconds are a snapshot. Use the separate retention drill for leak checks. Read, warmup, form and redirect counts exclude browser visits, readiness and preflight checks.
