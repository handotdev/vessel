import { Link } from "vessel-react"
import { blog, quickStart, whatIsVessel as post } from "../../../lib/contents"
import { Metadata } from "../../metadata"
import { github, Page } from "../../site"
import { Listing } from "../../ui"
import { PostInfo } from "../post-info"
import { AlbumExample } from "./album"
import "../style.css"

export default function WhatIsVessel() {
  return (
    <Page current="blog">
      <Metadata {...post} article={post} />
      <main className="blogPost">
        <article>
          <Link className="blogLink" href={blog.path}>{blog.title}</Link>
          <h1>{post.headline}</h1>
          <PostInfo {...post} />
          <p className="postLead">
            Vessel is an open-source, full-stack React framework for building fast websites and web apps.
            You write React and TypeScript. A native HTTP server written in Blood handles requests, and
            Vessel decides at build time which parts of each page need JavaScript in the browser.
          </p>
          <p>
            I built an <a href="#hydration">album page</a> to show you what that means.
            The price changes depending on whether you want the record on vinyl or CD.
            In the first version, React renders the price on every request and the browser downloads
            zero JavaScript.
          </p>

          <h2 id="why-vessel">Why I built Vessel</h2>
          <p>
            I spent part of my <a href="https://han.dev/posts/the-coming-renaissance-of-fast-software/">Christmas break</a> building
            Vessel. A few days earlier, Anomaly had released a programming language
            called <a href="https://github.com/anomalyco/blood">Blood</a>. I wanted to find out how fast
            I could make a React app with a native server underneath it.
          </p>
          <p>
            But a server can answer in a millisecond and still leave you staring at a button that
            doesn’t work yet.
          </p>
          <p>
            Think about buying a record. How long before you can see the price? And once you can see
            the Like button, how long before you can click it?
          </p>
          <p>
            The second question got me interested in what happens when I add a single React hook to
            a page. I want to write the button, put it next to the price and let the framework figure
            out how much JavaScript that should cost.
          </p>

          <h2 id="how-vessel-works">How the Vessel React framework works</h2>
          <p>
            Say you open <code>/album?format=cd</code>. By default, Vessel’s native server handles the HTTP
            request. It can serve files and <Link href="/deployment#mixed-pages">prerendered pages</Link> directly.
            For a live price, it passes the request to Node.js, where your React code runs.
          </p>
          <p>
            The file <code>app/album/page.tsx</code> defines the <Link href="/routing">route</Link>.
            Its <code>load()</code> function reads the format and returns the title and price. Vessel passes
            that data to your component and renders the result to HTML. The first response already includes the price.
          </p>
          <p>
            You can query a database in <code>load()</code> and use <code>useState</code> in the same file.
            Vessel leaves the loader and its server-only dependencies out of the browser build. Everything you return
            from the loader can reach the visitor, so return only the fields they should see.
          </p>
          <p>
            To save a record to someone’s collection, add a <Link href="/data#forms">form with a server action</Link>.
            A native form posts to the same URL, where <code>action()</code> can check permissions, validate
            the submission and save it. That flow works with JavaScript turned off.
          </p>

          <h2 id="hydration">How much JavaScript does a Like button need?</h2>
          <p>
            React calls the process of attaching interactive behavior to existing HTML <em>hydration</em>.
            Vessel automates selective hydration by checking each page, its layouts and their imports at build time.
          </p>
          <p>
            I built the same album page three ways. Select a version below, try the button and open the source
            to see what changed.
          </p>
          <AlbumExample />
          <p>
            <strong>Album only.</strong> The server can show $24 for vinyl and $12 for a CD. Both requests
            return HTML with zero scripts. A page can be different on every request and still ship zero JavaScript.
          </p>
          <p>
            <strong>Like button.</strong> I added a <code>Like</code> component with its own state.
            Vessel hydrates just that button as an <Link href="/rendering#islands">island</Link>.
            The title and price stay HTML. The <code>useHydrated()</code> hook lets me enable the button
            as soon as it can handle a click. The Like lasts until you reload.
          </p>
          <p>
            <strong>Shared state.</strong> I wanted a heart to appear beside the title, too.
            I moved the state up to the page so the button and heading could share it. Vessel switched to
            full hydration. I didn’t change a build setting.
          </p>
          <p>
            The biggest jump was adding the first button. Even a single island needs React in the browser.
            Sharing state across this small page added just 3,108 bytes. I’d happily spend those bytes to
            keep the title and the button in sync.
          </p>
          <p>
            I built this site with Vessel, too. Try the <Link href="/example">record player</Link>, pick{" "}
            <em>After Rain</em> and click <strong>View code</strong>. The loader sent all four records in
            one request. You can watch the selected record change in React state without fetching the catalog again.
          </p>

          <h2 id="server-performance">What happens when the server gets busy?</h2>
          <p>
            In one test, every timed request succeeded. If I’d only counted those requests, I’d
            have missed 8,930 errors. They all happened during bursts and warmup at 256 concurrent
            clients, when connections came in faster than the React renderer could accept them.
          </p>
          <p>
            I changed Vessel’s native server to wait up to 500 ms for a spot in the renderer’s queue.
            I ran <Link href="/benchmarks#connections-19">the same test on an Apple M4 Pro</Link> with
            1,908,736 requests per version. Alpha.18 returned 8,930 HTTP 502 responses. Alpha.19 completed
            every request. That’s why I publish the warmup results alongside the latency numbers.
          </p>

          <h2 id="when-to-use-vessel">When should you use Vessel?</h2>
          <p>
            Try Vessel on a site where different pages need different amounts of React. A record shop might
            have a catalog of mostly HTML, an album page with one interactive control and a listening room
            where the player and queue share state.
          </p>
          <p>
            If you know Next.js, <code>page.tsx</code> and <code>layout.tsx</code> will look familiar.
            Vessel uses loaders and actions for server work. It doesn’t implement React Server Components.
            The <Link href="/migration#nextjs">migration guide</Link> walks through moving a single route.
          </p>
          <p>
            Vessel is in alpha. Use test data while you evaluate it. You can run the regular server with
            Blood or Node.js, export a public site as files, or try the experimental standalone executable.
            Check the <Link href="/deployment#builds">deployment guide</Link> for what each build supports.
          </p>

          <h2 id="get-started">Try Vessel in a new React app</h2>
          <p>I recommend Node.js 22.24 or newer and npm 10 or newer.</p>
          <Listing file="Terminal" terminal source={quickStart} />
          <p>
            Open the URL in your terminal. If your machine doesn’t support Blood, start the dev server
            with <code>npm run dev -- --engine node</code>. The <Link href="/start">quick start</Link> walks
            you through your first edit.
          </p>
          <p>
            To repeat the experiment, copy one version from <a href="#hydration">the album example</a> into
            a new file at <code>app/album/page.tsx</code>. Visit <code>/album</code> and{" "}
            <code>/album?format=cd</code>. Stop the dev server, then run these commands.
          </p>
          <Listing file="Terminal" terminal source={"npm run build\nnpm run --silent explain -- /album --json"} />
          <p>
            Under <code>build.browser</code>, look for <code>mode</code> and <code>wireBytesWithGzip</code>.
            Try another version and rebuild. Your byte counts can change with the version of Vessel and the
            rest of your app.
          </p>
          <p>
            Try it on a page of your own. If you’re surprised by what ships,{" "}
            <a href={github + "/issues/new/choose"}>open an issue on GitHub</a> with the smallest example
            you can share. Those are the pages I want to test next.
          </p>
        </article>
      </main>
    </Page>
  )
}
