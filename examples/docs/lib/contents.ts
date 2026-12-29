export const siteOrigin = "https://vesseljs.com"
export const headline = ["The fastest", "React framework"]
export const pickerTitle = "Record picker"
export const selectorTitle = "Record selector"
export const blog = {
  path: "/blog",
  title: "Blog",
  description: "Engineering notes from the people building Vessel, the open-source React framework. Read about server rendering, browser JavaScript and performance.",
}

export type BlogPost = {
  path: string
  headline: string
  title: string
  description: string
  published: string
  author: { name: string; url: string }
}

export const whatIsVessel: BlogPost = {
  path: "/blog/what-is-vessel",
  headline: "What is Vessel?",
  title: "What is Vessel? How the Vessel React framework works",
  description: "Vessel is an open-source React framework with a native HTTP server written in Blood. See how one React page serves live prices with zero browser JavaScript.",
  published: "2026-12-29T20:46:10Z",
  author: { name: "Han Wang", url: "https://han.dev/" },
}

export const posts: BlogPost[] = [whatIsVessel]

export const changelog = {
  path: "/changelog",
  title: "Changelog",
  description: "New features, fixes and release notes for Vessel and create-vessel-app, from the latest release back to the first public alpha.",
}

export const benchmarkPage = {
  path: "/benchmarks",
  title: "Benchmarks",
  hint: "Compare server response times, browser downloads and the time it takes to see an edit.",
}

export const guideGroups = [
  {
    title: "Get started",
    pages: [
      { path: "/start", title: "Quick start", hint: "Create a React app, edit the home page and add a route." },
      { path: "/migration", title: "Migration", hint: "Move one route to Vessel and compare it with the original before moving the rest." }
    ]
  },
  {
    title: "Build your app",
    pages: [
      { path: "/routing", title: "Routing", hint: "Match a URL to a page, share a layout and add an API." },
      { path: "/data", title: "Data & forms", hint: "Read data, save changes and control what reaches the browser." },
      { path: "/rendering", title: "Browser JavaScript", hint: "See which parts of a page need JavaScript and check what a visitor downloads." },
      { path: "/cache", title: "Caching", hint: "Reuse public data across requests and refresh it after a write." }
    ]
  },
  {
    title: "Test & deploy",
    pages: [
      { path: "/debugging", title: "Debugging", hint: "Fix a broken edit and trace a request from the URL to the response." },
      { path: "/deployment", title: "Deployment", hint: "Choose a build for your app, deploy it and verify the result." }
    ]
  }
]

export const chapters = guideGroups.flatMap(group => group.pages)

// Starting fresh and migrating are alternative entry points. Both lead to Routing.
export function adjacentGuides(index: number) {
  const previous = chapters[index - 1]
  const next = chapters[index + 1]
  return {
    previous: previous?.path === "/migration" ? chapters[index - 2] : previous,
    next: next?.path === "/migration" ? chapters[index + 2] : next
  }
}

export const command = "npx create-vessel-app@latest my-app"
export const quickStart = [command, "cd my-app", "npm run dev"].join("\n")
