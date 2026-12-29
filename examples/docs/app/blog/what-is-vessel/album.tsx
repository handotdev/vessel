import { useState } from "react"
import { Listing } from "../../ui"
import { album, heart, shared } from "./examples"

const versions = [
  { name: "Album only", hydrates: "None", bytes: "0", source: album },
  { name: "Like button", hydrates: "Button only", bytes: "70,723", source: heart },
  { name: "Shared state", hydrates: "Whole page", bytes: "73,831", source: shared },
]

export function AlbumExample() {
  const [version, select] = useState(1)
  const [liked, like] = useState(false)
  const current = versions[version]
  return (
    <figure className="albumExample">
      <div className="albumPreview">
        <img src="/sleeves/blue-hour.svg" width="114" height="114" alt="" />
        <div aria-live="polite">
          <strong>Blue Hour{version === 2 && liked && <span> ♥</span>}</strong>
          <span>Emi Sato Trio</span>
          <span>$24</span>
        </div>
        {version !== 0 && (
          <button type="button" aria-pressed={liked} onClick={() => like(!liked)}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill={liked ? "currentColor" : "none"}
              stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M12 21 3 12C-3 5 6-2 12 5 18-2 27 5 21 12Z" />
            </svg>
            {liked ? "Liked" : "Like"}
          </button>
        )}
      </div>
      <table aria-label="Initial external JavaScript for three builds of the album page">
        <thead>
          <tr><th scope="col">Version</th><th scope="col">React hydration</th><th scope="col">JS bytes</th></tr>
        </thead>
        <tbody>
          {versions.map(({ name, hydrates, bytes }, i) => (
            <tr key={name}>
              <th scope="row">
                <button type="button" aria-pressed={version === i}
                  onClick={() => { select(i); like(false) }}>{name}</button>
              </th>
              <td>{hydrates}</td>
              <td>{bytes}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <details>
        <summary>View source for {current.name.toLowerCase()}</summary>
        <Listing key={version} file="app/album/page.tsx" source={current.source} />
      </details>
      <figcaption>
        We built each version separately in a fresh Vessel 0.2.0-alpha.28 app with React 19.3.1. The counts cover
        external scripts on a direct visit with gzip enabled. They exclude HTML, inline data, CSS and images.
      </figcaption>
    </figure>
  )
}
