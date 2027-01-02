# Vessel private preview

Use Node.js 22.24.0 or newer and npm 10+. To create another app, replace the path below with the local installer archive. Offline installation needs a populated npm cache for React, TypeScript and the other dependencies.

```sh
npx --yes --offline --package=file:/path/to/installer.tgz create-vessel-app my-app --offline
cd my-app
npm run dev
```

In an existing app, start with `npm run dev`. Click **Add a star** twice, then edit the greeting in `app/page.tsx`. Both stars should stay visible. Run `npm run check` for TypeScript, `npm run build && npm start` for the Blood and Node.js server, or `npm run export` for a static site.

Keep `vendor/vessel-react.tgz` with `package-lock.json`. The lockfile pins this exact SDK. Do not publish this preview.

## Build a standalone executable

Run `./node_modules/.bin/vessel check --standalone` first. This checks the app and its server imports without preparing the runtime, running loaders or replacing the last build.

The bundled installer includes the runtime archives. For the compact installer, copy the matching `vessel-react-runtime-TARGET-VERSION.tgz` from the same release into `vendor/` first. Use the runtime version from the release manifest.

```sh
./node_modules/.bin/vessel runtime --offline
npm run build -- --standalone --offline
./node_modules/.bin/vessel verify
```

Standalone is experimental. Use the regular server for Node packages, streaming pages, multipart actions or shutdown callbacks. See the [installed guide](node_modules/vessel-react/README.md) for routing, forms, browser JavaScript and supported targets.
