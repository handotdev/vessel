export function PostInfo({ author, published }: { author: string; published: string }) {
  const date = new Date(published).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" })
  return (
    <div className="postInfo">
      <span>By {author}</span>
      <span aria-hidden="true">·</span>
      <time dateTime={published}>{date}</time>
    </div>
  )
}
