import type { LoadContext, PageProps } from 'vessel-react'

// Public shelf notes can be built once. A signed-in request still needs its
// own view. Keep the payload and work identical for both compiler versions.
export const prerender = true
export function load({request}: LoadContext) {
  const session = request.headers.get("cookie")?.match(/^trial=t([0-9]+)$/)
  const reader = session ? "private-member-" + session[1] : "public-listener"
  const tracks = Array.from({length:24},(_,i)=>({number:i+1,title:"Side "+(i<12?"A":"B")+" track "+(i%12+1)}))
  return {reader,tracks}
}
export default function Notes({data}: PageProps<typeof load>) {
  return <article>
    <h1>{data.reader}</h1>
    <ol>{data.tracks.map(track=><li key={track.number}>{track.title}</li>)}</ol>
  </article>
}
