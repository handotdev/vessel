// Add one entry per public SDK version, then run node tools/docs-releases.mjs --write.
// npm supplies the dates and archive sizes. Keep private builds out of this list.
export const releaseNotes: Record<string, {
  title: string
  notes: string[]
  guide?: { label: string; href: string }
  benchmark?: { label: string; href: string }
}> = {
  "0.2.0-alpha.35": {
    title: "Download the next page without running it early",
    notes: [
      "Follow a link and Vessel can fetch the next page’s code while the server runs `load()`. Only the page the server confirms runs. A failed navigation can show your error page without running the rejected page first.",
      "With JavaScript disabled, WebKit went from seven unused script requests to zero on our saved records page. With JavaScript enabled, both releases loaded eight scripts. The total grew by 88 uncompressed bytes.",
      "If you start scrolling before React takes over, Vessel keeps the active stylesheet in place. This fixes a jump to the top of the page in WebKit."
    ],
    guide: { label: "Link pages", href: "/routing#part-3" },
    benchmark: { label: "Compare script requests", href: "/benchmarks#scripting-35" },
  },
  "0.2.0-alpha.34": {
    title: "A 23.8% smaller SDK and clearer form errors",
    notes: [
      "Rebuilding the three HTTP listeners cut the compressed `vessel-react` download from 905,816 bytes in alpha.33 to 689,900 bytes in alpha.34.",
      "The HTTP server and standalone executable now use Blood 0.0.30, which includes upstream security fixes. Update your SDK and restart the server. If you deploy an executable, run `npx vessel build --standalone` again and replace the old binary.",
      "If the server stops responding during a form submission, Vessel now asks visitors to check whether it went through before submitting again. The Blood listener returns HTML for a native form and JSON for an enhanced form, without replaying the request.",
      "Run `npx vessel --version --json` inside your project to check the installed HTTP listener and see the SDK, Node.js and Blood versions. New standalone builds use runtime `0.2.0-alpha.17`. Add `--target linux-x64` to check the Linux x64 listener from your development machine.",
    ],
    guide: { label: "Upgrade an existing app", href: "/start#upgrade" },
    benchmark: { label: "Compare package sizes", href: "/benchmarks#package-versions" },
  },
  "0.2.0-alpha.33": {
    title: "Hydrate just the controls in a shared layout",
    notes: [
      "Keep a cart button’s hooks inside the button and put it in `app/layout.tsx`. Pages can share its script while the rest of the layout stays HTML. Hooks in the layout itself still require full hydration.",
      "With the same shared cart button, our catalog sent 5.3% less JavaScript than alpha.32, down from 75,408 to 71,403 bytes with gzip enabled. Hydration data fell from 1,600 to 16 bytes. The plain cart form still works with JavaScript disabled.",
      "For plain HTML and isolated controls, Vessel can skip converting unused loader data to JSON. Shared reads and client navigation keep their existing data format.",
      "When an API stream times out, the regular server and Node adapter now cancel the producer even if a read or write finishes just before the socket closes. In a test that forced this sequence, cleanup ran 48 out of 48 times, up from 0 on alpha.32.",
      "The npm quickstart matches GitHub. Build and start messages use project scripts that work without a global install.",
      "This release includes Blood 0.0.28 and SQLite fixes for generated column depth and defensive mode. Upgrade your local `vessel-react` package and run `npx vessel build --standalone` again to update the executable.",
    ],
    guide: { label: "Share a control across pages", href: "/rendering#layout-controls" },
    benchmark: { label: "Compare the cart button results", href: "/benchmarks#layout-33" },
  },
  "0.2.0-alpha.32": {
    title: "Updated SQLite for standalone apps",
    notes: [
      "Vessel now includes SQLite’s fix for resetting a JSON cursor after an allocation fails. On Apple silicon, Linux ARM64 and Linux x64, upgrade your local `vessel-react` package and run `npx vessel build --standalone` again to include the fix in your executable.",
    ],
  },
  "0.2.0-alpha.31": {
    title: "Keep public pages fast behind a tracing proxy",
    notes: [
      "When a proxy adds `traceparent` or `X-Cloud-Trace-Context`, anonymous visitors can still get cached responses and prerendered pages. Requests with a session cookie still render live.",
    ],
  },
  "0.2.0-alpha.30": {
    title: "Keep page metadata in the document head",
    notes: [
      "Titles, descriptions and other metadata stay in `<head>` even when React puts a script or stylesheet first. This also works when you stream a page.",
    ],
  },
  "0.2.0-alpha.29": {
    title: "Return to the right spot on a long page",
    notes: [
      "Follow a link to a section, scroll a little farther, then use Back and Forward. Vessel restores the position you left, even when the URL ends in `#section`.",
    ],
  },
  "0.2.0-alpha.28": {
    title: "Smaller downloads with Blood 0.0.26",
    notes: [
      "We rebuilt the HTTP listeners and standalone runtimes with Blood 0.0.26. The compressed `vessel-react` package shrank by 9,757 bytes, from 921,825 to 912,068 bytes.",
    ],
    benchmark: { label: "Compare package sizes", href: "/benchmarks#package-versions" },
  },
  "0.2.0-alpha.27": {
    title: "Show your error page when a form action fails",
    notes: [
      "A failed form action can now show your app’s custom error page. An older tab keeps the failure visible so the visitor can see what happened.",
    ],
  },
  "0.2.0-alpha.26": {
    title: "Keep site data instructions on redirects",
    notes: [
      "If a loader redirects to another site and sends `Clear-Site-Data`, Vessel passes the header to the browser. This lets a sign-out flow clear local data before the visitor leaves.",
    ],
  },
  "0.2.0-alpha.25": {
    title: "Jump to the top without losing page state",
    notes: [
      "A `Link` to `#` on the current page now uses the browser’s built-in scroll behavior. React keeps the page mounted, so a draft or an open panel stays in place.",
    ],
  },
  "0.2.0-alpha.24": {
    title: "Follow redirects to another site",
    notes: [
      "If a loader redirects to a different origin during link navigation or a form submission, the browser opens the destination as a page. The destination no longer needs to accept a cross-origin data request.",
    ],
  },
  "0.2.0-alpha.23": {
    title: "Report the methods each route accepts",
    notes: [
      "When Vessel rejects a `TRACE` request with `405 Method Not Allowed`, the `Allow` header lists the methods supported by that route.",
      "Blood’s internal routing headers no longer count against the client’s 16 KiB request header limit.",
    ],
  },
  "0.2.0-alpha.22": {
    title: "Use packages that import their own server.js",
    notes: [
      "A browser dependency can import a file named `server.js` inside its own package. Vessel still blocks imports of your app’s server-only code from the browser.",
    ],
  },
}
