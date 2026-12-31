import published from "./npm-releases.json" with { type: "json" }
import { releaseNotes } from "./release-notes.ts"
import alpha19 from "./npm-alpha-19.json" with { type: "json" }
import alpha20 from "./npm-alpha-20.json" with { type: "json" }
import alpha21 from "./npm-alpha-21.json" with { type: "json" }

// Newest first. Published times are the vessel-react registry timestamps in UTC.
type Release = {
  version: string
  published: string
  title: string
  notes: string[]
  guide?: { label: string; href: string }
  benchmark?: { label: string; href: string }
}

export const releases: Release[] = [
  ...published.map(({ framework: { version, published } }) => {
    const note = releaseNotes[version]
    if (!note) throw new Error("Add release notes for " + version)
    return { version, published, ...note }
  }),
  {
    version: alpha21.framework.version,
    published: alpha21.framework.published,
    title: "Keep your place after a refresh",
    notes: [
      "Refresh a page or come back from another site and Vessel restores your scroll position in the same tab. If you scroll before React starts, Vessel keeps your new position.",
      "This works when the tab can use session storage. Static exports use the browser’s own scroll restoration.",
    ],
    guide: { label: "Link between pages", href: "/routing#part-3" },
  },
  {
    version: alpha20.framework.version,
    published: alpha20.framework.published,
    title: "Check shared controls once per build",
    notes: [
      "If several pages import the same interactive button, Vessel checks its module once per production build. Each page still has to import a valid component before Vessel can hydrate just the button.",
    ],
    guide: { label: "Make one control interactive", href: "/rendering#islands" },
  },
  {
    version: alpha19.framework.version,
    published: alpha19.framework.published,
    title: "From 8,930 errors to zero",
    notes: [
      "We sent 1,908,736 requests per version to a live React page on one Apple M4 Pro. Alpha.18 returned 8,930 HTTP 502 responses during bursts and warmup at 256 clients. Alpha.19 completed every request.",
      "When the React renderer’s connection queue filled up, Blood used to return a 502 immediately. It now holds unsent requests for up to 500 ms while it connects. It never replays a form submission that may have reached your app.",
      "Vessel now builds request headers once on live reads. After warmup with 32 clients, median throughput rose 26%, from 28,613 to 36,179 requests per second. Median p95 latency fell 21%, from 1.957 ms to 1.542 ms.",
      "Add `export const prerender = true` to let Blood serve built HTML and navigation data directly to anonymous visitors. A visitor with a session cookie still gets a live React render in Node.js at the same URL.",
      "On supported Node.js versions, Blood can restart a crashed renderer while continuing to serve public files and prerendered pages.",
      "Files in `public/` now support byte ranges. Visitors can resume downloads and seek through videos.",
    ],
    guide: { label: "Serve public pages alongside live routes", href: "/deployment#mixed-pages" },
    benchmark: { label: "Compare alpha.18 and alpha.19", href: "/benchmarks#connections-19" },
  },
  {
    version: "0.2.0-alpha.18",
    published: "2026-12-26T02:05:28.021Z",
    title: "Full-Stack Alpha",
    notes: [
      "Handle file uploads in a page action with `export const multipart = true`. To show the page while a slower query finishes, use `export const stream = true` with React Suspense.",
      "The regular server can log request IDs, limit uploads and close a database pool on shutdown. New container projects use the same Node.js dependencies as `npm run build` and `npm start`.",
      "If someone submits a form from a tab opened before a deployment, Vessel can load a fresh page after the save without repeating the POST. The dev server also picks up subsequent edits after an editor replaces a file on Linux.",
    ],
    guide: { label: "Plan an upgrade and rollback", href: "/deployment#rollout" },
  },
  {
    version: "0.2.0-alpha.17",
    published: "2026-12-25T23:33:28.362Z",
    title: "Blood 0.0.23 on all three platforms",
    notes: [
      "The HTTP listener and the optional standalone runtime now use Blood 0.0.23 on Apple silicon and on glibc Linux for ARM64 and x64. Restart the regular server after you upgrade. For standalone, rebuild your executable with the updated runtime.",
    ],
    guide: { label: "Choose an engine", href: "/deployment#part-2" },
  },
  {
    version: "0.2.0-alpha.16",
    published: "2026-12-25T19:41:34.636Z",
    title: "Faster signed-in pages and a fix for idle connections",
    notes: [
      "Vessel spends less time validating lists of records returned by `load`. It still checks every field. Requests with a cookie or an `Authorization` header still bypass the shared loader cache.",
      "A request could get a 502 when it arrived just as the Node.js renderer closed an idle connection. Blood now manages that connection’s idle timeout. The direct Node.js server is unchanged.",
    ],
    guide: { label: "Upgrade an existing app", href: "/start#upgrade" },
  },
  {
    version: "0.2.0-alpha.15",
    published: "2026-12-25T09:39:55.746Z",
    title: "Faster edits, navigation and static exports",
    notes: [
      "The dev server reuses compiled code for unchanged pages after an edit. When you follow a link, Vessel can fetch styles alongside page data and reuse compressed results for public loaders.",
      "Run `npm run export -- --concurrency 4` to build up to four paths of a route at once. The default is still one path at a time.",
    ],
    guide: { label: "Export a static site", href: "/deployment#export" },
  },
  {
    version: "0.2.0-alpha.14",
    published: "2026-12-25T09:26:02.414Z",
    title: "A clearer development error dialog",
    notes: [
      "The dialog highlights the failing line and groups framework calls separately in the stack. Wrap long lines, copy a file location or use the left and right arrow keys to move between errors.",
    ],
    guide: { label: "Fix a broken edit", href: "/debugging#errors" },
  },
  {
    version: "0.2.0-alpha.13",
    published: "2026-12-25T07:11:08.536Z",
    title: "Server forms and smaller installs",
    notes: [
      "Define `action` alongside `load` to handle forms even when JavaScript is disabled. In production, Vessel can send plain HTML, hydrate a single control or hydrate the whole page. Set `maxInitialJsBytes` to limit JavaScript per route.",
      "The `vessel-react` download dropped from 56.8 MB to 908 KB. Standalone builds now fetch only the runtime for the platform you target.",
    ],
    guide: { label: "Explore rendering modes", href: "/rendering" },
  },
  {
    version: "0.2.0-alpha.12",
    published: "2026-12-25T05:58:59.752Z",
    title: "Development error overlay",
    notes: [
      "An overlay shows the failing code and its location in your browser. Copy the details with one click, then save a fix to return to your app.",
      "The dev server finds a free port when the default is busy. New projects include `AGENTS.md` with setup and verification steps for coding agents.",
    ],
    guide: { label: "Debug an app", href: "/debugging" },
  },
  {
    version: "0.2.0-alpha.11",
    published: "2026-12-25T05:36:29.940Z",
    title: "Faster navigation between pages",
    notes: [
      "Follow a second link while a page is loading and Vessel can render the new destination without waiting for the first page’s imports. Vessel also indexes dynamic routes and reuses validated loader data when rendering.",
    ],
  },
  {
    version: "0.2.0-alpha.10",
    published: "2026-12-25T05:25:25.736Z",
    title: "MIT licensing and Markdown support",
    notes: [
      "Both npm packages now include the MIT license. Vessel serves `.md` files from `public/` as `text/markdown` so tools can read guides directly.",
    ],
  },
  {
    version: "0.2.0-alpha.9",
    published: "2026-12-25T04:08:34.048Z",
    title: "Private requests and server-only code",
    notes: [
      "Requests with cookies or authorization headers bypass the shared cache, even when a header is empty. The build also checks imports and public assets for files that belong on the server.",
    ],
    guide: { label: "Read the caching guide", href: "/cache" },
  },
  {
    version: "0.2.0-alpha.8",
    published: "2026-12-25T03:46:15.975Z",
    title: "Full-stack apps on Vercel",
    notes: [
      "New projects include `Dockerfile.vercel`. The Vercel Container preset builds an experimental standalone server that runs React, loaders and API routes. Static sites can still use `npm run export`.",
    ],
    guide: { label: "Deploy to Vercel", href: "/deployment#vercel" },
  },
  {
    version: "0.2.0-alpha.7",
    published: "2026-12-25T02:30:36.205Z",
    title: "A clearer terminal logo",
    notes: [
      "The Vessel mark in the CLI now has mirrored strokes and a centered base.",
    ],
  },
  {
    version: "0.2.0-alpha.6",
    published: "2026-12-25T02:21:54.337Z",
    title: "Prerendering and catch-all routes",
    notes: [
      "Use `generateStaticParams` to export dynamic pages and `[...slug]` to match nested paths. Configure redirects and trailing slashes in `vessel.config.json`.",
    ],
    guide: { label: "Explore routing", href: "/routing" },
  },
  {
    version: "0.2.0-alpha.5",
    published: "2026-12-25T01:49:55.628Z",
    title: "Static export and clearer CLI output",
    notes: [
      "The starter gained `npm run export` for fixed pages without loaders. The CLI now shows the project location, installation progress and the commands to run next.",
    ],
  },
  {
    version: "0.2.0-alpha.2",
    published: "2026-12-25T00:11:13.309Z",
    title: "A faster first paint for new apps",
    notes: [
      "The starter paints its artwork, fonts and saved theme before React hydrates. The standalone runtime also gained support for more Node.js APIs, including `Buffer` and `EventEmitter`.",
    ],
  },
  {
    version: "0.2.0-alpha.1",
    published: "2026-12-24T21:33:41.720Z",
    title: "Vessel’s first public alpha",
    notes: [
      "Create a TypeScript app with `create-vessel-app`. File-based routes let you keep a server loader and an interactive React component in one file. Blood handles HTTP and Node.js renders React by default.",
    ],
    guide: { label: "Create an app", href: "/start" },
  },
]
