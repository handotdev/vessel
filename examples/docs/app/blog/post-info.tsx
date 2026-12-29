import type { BlogPost } from "../../lib/contents"

export function PostInfo({ author, published }: BlogPost) {
  const date = new Date(published).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" })
  return (
    <div className="postInfo">
      <span>By <a href={author.url} rel="author">{author.name}</a></span>
      <span aria-hidden="true">·</span>
      <time dateTime={published}>{date}</time>
    </div>
  )
}
