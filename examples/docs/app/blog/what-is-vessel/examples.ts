const loader = `export function load({ request }: LoadContext) {
  const url = new URL(request.url)
  const cd = url.searchParams.get("format") === "cd"
  return { title: "Blue Hour", price: cd ? 12 : 24 }
}`

const page = "export default function Album({ data }: PageProps<typeof load>) {"
const state = `  const [liked, setLiked] = useState(false)
  const ready = useHydrated()`
const button = `<button disabled={!ready} aria-pressed={liked}
      onClick={() => setLiked(!liked)}>
      {liked ? "Liked" : "Like"}
    </button>`
const imports = `import { useState } from "react"
import { useHydrated, type LoadContext, type PageProps } from "vessel-react"`

export const album = `import type { LoadContext, PageProps } from "vessel-react"

${loader}

${page}
  return (
    <main>
      <h1>{data.title}</h1>
      <p>\${data.price}</p>
    </main>
  )
}`

export const heart = `${imports}

${loader}

function Like() {
${state}
  return (
    ${button}
  )
}

${page}
  return (
    <main>
      <h1>{data.title}</h1>
      <p>\${data.price}</p>
      <aside><Like /></aside>
    </main>
  )
}`

export const shared = `${imports}

${loader}

${page}
${state}
  return (
    <main>
      <h1>{data.title}{liked ? " ♥" : ""}</h1>
      <p>\${data.price}</p>
      ${button.replaceAll("\n", "\n  ")}
    </main>
  )
}`
