# Unreleased changes since 0.2.0-alpha.33

The public SDK still uses the regular server by default. The changes below are for testing this branch. Release notes for published versions live in the [changelog](https://vesseljs.com/changelog).

## Choose a runtime at build time

Run `npx vessel check` to see whether the app can run as an executable. Select the runtime at build time in `vessel.config.json`.

```json
{"runtime":"auto"}
```

Use the same `npm run build` and `npm start` commands for both results.

- A compatible app builds one Blood + V8 executable. The serving machine needs compatible system libraries. Node.js and the source tree stay on the build machine.
- An app that needs a Node API or server dependency such as `pg` builds for Blood + Node. Deploy the regular build, Node.js and production dependencies. The check shows the import path or feature behind this decision.
- Pin `"node"` or `"standalone"` when the environment supports only one. A failed type check, download or verification stops the build. Check the selected output before copying artifacts. A previous executable may still exist.
- Existing apps keep their regular build unless they opt in. The [offline starter](tests/production/HANDOFF.md) also accepts `--auto`.

## Rendering, routing and SQLite

- Eligible server views skip redundant header processing and React renders. The compiler can render a simple list of escaped fields directly and falls back to React for unsupported data or markup.
- Blood indexes large route tables. The embedded runtime uses local V8 handles for SQLite rows. A prepared query picks up new column names after a schema change.
- Other shoppers can read while a save waits for SQLite. In a [local lock test](native/experiments/phase2/EVIDENCE.md#reading-while-a-save-waits), eight reads went from 444-497 ms to 1.1-6.7 ms. The example only retries admission before the transaction starts. Standalone exposes `tryBeginImmediate()` and reports `dbWriteDeferrals` separately from busy errors.
- Standalone gains catch-all routes, redirects, trailing slash rules and custom error pages. Use the regular server for streaming React, multipart actions, shutdown callbacks and unsupported server packages.

## Resume public downloads

- Standalone can serve a single byte range from an embedded video, PDF or other public file with one stored representation. Blood sends the requested slice directly from the executable.
- A matching `If-None-Match` can return 304 with no body. To continue a partial download, send the original strong ETag in `If-Range`. If the file changes, replace the old bytes with the complete 200 response.
- Files with a precompressed copy keep one weak ETag and use whole responses. [Check your deployment](examples/docs/public/deployment.md#resume-a-public-download) before relying on range support.

## Startup, shutdown and workers

- Standalone prints the URL after binding the socket, including the actual port selected with `--port 0`. A busy fixed port produces an error with recovery instructions.
- A shutdown signal can wake the Blood listener immediately. Active responses keep the same drain deadline.
- Standalone still uses one V8 worker by default. With multiple workers, Blood can send new requests to an idle worker while a save is blocked. Each worker has separate module state. [Test this with your deployment settings](native/experiments/phase2/OPERATIONS.md#test-a-busy-worker).
- When the only interactive control on a page takes no props, Vessel reuses the encoded empty state. The browser receives the same data as before.

## Verify a candidate

Start with the [record shop](native/experiments/phase2/README.md), [storefront checks](tests/production/storefront/README.md) and [operator drill](native/experiments/phase2/OPERATIONS.md). The storefront checks cover script delivery, latency, throughput and retained memory. The rollout rehearsal uses two live replicas, real forms and a durable journal to distinguish a lost reply from a lost write.

Keep default and standalone results separate. A passing local test does not qualify a hosted deployment or an untested architecture. Follow the [release checklist](tools/npm/RELEASE-READINESS.md) before promoting either runtime.
