import type { BlogPost } from "../../lib/contents"

export function PostDate({ published }: Pick<BlogPost, "published">) {
  const date = new Date(published).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" })
  return <time dateTime={published}>{date}</time>
}

export function Byline({ author }: Pick<BlogPost, "author">) {
  return <span className="postByline">By <a href={author.url} rel="author">{author.name}</a></span>
}

export function PostInfo({ author, published }: BlogPost) {
  return (
    <div className="postInfo">
      <Byline author={author} />
      <span aria-hidden="true">·</span>
      <PostDate published={published} />
    </div>
  )
}
