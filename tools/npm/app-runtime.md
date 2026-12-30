## Check the production output

Production can skip hydration when a page and its layouts contain only literal JSX. Run `npm run explain -- /` after a build to inspect the initial JavaScript. The interactive starter uses React in the browser.

To check which server fits your app, run `./node_modules/.bin/vessel check`. With `"runtime": "auto"` in `vessel.config.json`, `npm run build` selects a single server and `npm start` runs that build. Use `"node"` for a regular server with Node packages or `"standalone"` to require an executable. Run `npm run explain -- /` to see the decision.

The first standalone build downloads only the selected runtime. For an offline build, prepare the runtime while connected.

```sh
./node_modules/.bin/vessel runtime --target linux-x64
npm run build -- --standalone --target linux-x64 --offline
./node_modules/.bin/vessel verify --target linux-x64
```

The other targets are `linux-arm64` and `darwin-arm64`. Build the macOS executable on a Mac with `codesign`. Omit `--target` in all three commands to use the current platform. Run `vessel verify` in the project to check a copy against this build before it leaves your machine. Add `--no-prerender` to the standalone build to render all pages on request. Set `VESSEL_RUNTIME_CACHE` to reuse the runtime across build jobs.
