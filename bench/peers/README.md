# Compare a release candidate against the public server

Run the same live catalog on eight production servers. Check the Git commit, the public SDK in the website lock, the candidate receipt, both Linux listeners and the host inside the standalone executable. Keep the [historical replay](../../native/experiments/phase1/peers/README.md) separate.

## Run locally

Use Node 22.18 or later, Docker with Linux ARM64, the cached image pinned in [run.sh](run.sh) and the [frozen launch inputs](../launch/README.md#run-another-production-comparison). The inputs include the locked production apps, Node 26.15.1 for Linux ARM64 and its supporting library. The benchmark runs on one machine, one server at a time. Leave the machine awake and avoid competing work.

1. Set `RELEASE` to a directory containing the preview archives, `receipt.json` and `manifest.json`. Set `RECEIPT_DIGEST` to the SHA-256 recorded by the build. Use a candidate that supports `--no-prerender` and executable verification.
2. Set `LAUNCH_INPUT` to the launch input directory and `CONTROL` to the public SDK tarball pinned by `examples/docs/package-lock.json`. Both Blood + Node servers must use the current two-process architecture.
3. Run from the checkout root. The optional last two arguments are the framework lab directory and an additional npm cache or directory of locked tarballs.

```sh
node bench/peers/compare.mjs "$RELEASE" "$RECEIPT_DIGEST" "$LAUNCH_INPUT" "$CONTROL"
```

The command creates a fresh private directory under `.work`, prints the input SHA-256, runs a pilot, checks its raw samples and then runs all 24 rounds. The pilot also visits each generated set route. The container is nonroot with networking disabled. Missing tarballs stop staging. No package is published.

## Explore one completed study

Use the output directory and input digest printed at the start of the same run. This command replays the trace and writes a self-contained comparison that works offline. Choose a new filename each time. A report with a repeated regression still exits with status 1. It preserves the finding for review.

```sh
node bench/peers/report.mjs "$OUT/input" "$OUT/study" "$INPUT_SHA" "$OUT/comparison.html"
```

The bars compare per-server medians. The percentages pair the selected Vessel runtime with each server in the same round. For latency, CPU and memory the gain is the reduction relative to that server. For throughput it is the increase. A mixed result means the direction is uncertain. The default vs public section always shows findings for Blood + Node, regardless of which runtime you select.

## Interpret the results

Read `study/review.json` alongside `study/linux.json`. To recalculate the review, set `OUT` to the printed output directory and `INPUT_SHA` to the benchmark input digest printed **before** the pilot.

```sh
node bench/peers/review.mjs "$OUT/input" "$OUT/study" "$INPUT_SHA"
```

- `reference` runs the public Blood + Node package. `vessel` runs the candidate on Blood + Node. `node` runs that candidate on the Node adapter. `standalone` runs the candidate as an isolated Blood + V8 executable with live rendering. The peers use Next.js Pages and App routers, React Router and TanStack Start.
- Each round rotates eight servers and six workloads. The suite measures live HTML at 1 and 32 clients, JSON, SVG, a changing route and a fixed arrival rate of 500 requests/s. The last workload measures latency from the scheduled arrival. Throughput at that fixed rate cannot rank servers.
- A positive `gain` means the candidate improved over the public server. Each value is a paired median percentage across 24 rounds. Time to the first successful rendered response includes startup. The report also shows leaders by workload. Use the full measurements to assess a close result before drawing a conclusion.
- For each competing server, `peers` shows the paired change in p95 and throughput for both Vessel runtimes. `ahead` or `behind` requires the 7th and 18th sorted differences and both half-run medians to agree on the direction. The interval describes this run. `mixed` means the evidence is inconclusive, even if one median looks faster. The Node adapter and public build are controls.
- `runtimes` shows two comparisons on the same SDK. `bloodVsNode` measures the Blood listener with the Node renderer against the Node adapter. `standaloneVsBlood` compares the V8 executable with Blood + Node. A positive gain favors the first server in each name. Use p95, throughput, server CPU per request and RSS together. The executable can use less CPU or memory even where the regular server is faster. RSS sums the resident pages across the process tree, so shared pages can count more than once.
- A median loss greater than 5% against the public default across all 24 pairs and in each 12-round half triggers a nonzero exit. A loss confined to one half can still affect the median and appears under `watch`. CPU totals below ten median timer ticks are too coarse to judge. Check those entries under `watch` as well. Never remove a noisy round or combine separate runs.
- `traffic` separates successful startup responses, pilot route checks, warmups and timed reads. Each pilot server also validates 97 other routes. The full study excludes these probes. The first connection attempts can be refused before a server listens. Those attempts count toward startup time. Only completed, validated HTTP responses count toward `verified`. These are local server measurements. They do not measure browser navigation, real networks or application-specific database costs. The review rejects any measured block whose elapsed time differs from wall time by 50 ms or more. This comparison complements rollout, compatibility and memory tests.
