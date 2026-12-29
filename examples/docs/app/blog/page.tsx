import { Link } from "vessel-react"
import { blog, posts } from "../../lib/contents"
import { Metadata } from "../metadata"
import { Page } from "../site"
import { Byline, PostDate } from "./post-info"
import "./style.css"

export default function Blog() {
  return (
    <Page current="blog">
      <Metadata {...blog} />
      <main className="blogIndex">
        <h1>{blog.title}</h1>
        {posts.map(post => (
          <article key={post.path}>
            <PostDate published={post.published} />
            <div>
              <h2>
                <Link href={post.path}>{post.headline} <span aria-hidden="true">→</span></Link>
              </h2>
              <p>{post.description}</p>
              <Byline author={post.author} />
            </div>
          </article>
        ))}
      </main>
    </Page>
  )
}
