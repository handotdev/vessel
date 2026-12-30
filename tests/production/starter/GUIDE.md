# Try the private Vessel standalone preview

This is the local `{sdk}` candidate at `{revision}`, with Blood {blood} and `{runtime}` runtimes. Keep this folder private. It includes a copy of the installer, the SDK, the runtime for each target and only the dependency archives named by the starter lockfile.

Use Node 22.24.0 or newer, npm 10+ and tar to create the app on Apple silicon or glibc Linux arm64 or x64. No registry login or network connection is needed. In this directory, run

```sh
node create.mjs ../my-app
```

Pick a new directory. The command checks its inputs, calls the packaged generator, installs offline with an isolated cache, type checks, builds and verifies the executable. Use `node create.mjs --check` for a read-only input check.

To run the result, enter the new project and start the executable. Visit [localhost](http://127.0.0.1:3000) and click **Add a star**. Press Control-C to stop.

```sh
cd ../my-app
./dist/my-app --host 127.0.0.1 --port 3000
```

To try an edit, run `npm run dev` and change `app/page.tsx`. Stop the development server. Check whether your routes and dependencies work with standalone, then rebuild and verify the executable.

```sh
./node_modules/.bin/vessel check --standalone
npm run build -- --standalone --offline --no-prerender
./node_modules/.bin/vessel verify
```

A failed check leaves the last working executable in place. Add `--json` to inspect the routes and build errors. The check cannot tell you whether an external service or a storage volume will be available at runtime.

Keep `vendor` with the project for future offline builds. The executable runs on the target OS and architecture with its system libraries. It does not need Node, npm, the source or the build directory. The regular server remains the choice for Node-only dependencies, streaming React pages, multipart actions and shutdown callbacks. See the installed [SDK guide](../my-app/node_modules/vessel-react/README.md).

These packages are for local evaluation. A successful build is only the first deployment check. Verify data storage, backups, proxy behavior and recovery before using real traffic.
