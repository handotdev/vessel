import { Link } from "vessel-react"
import { blog, posts } from "../../lib/contents"
import { Metadata } from "../metadata"
import { Page } from "../site"
import { PostInfo } from "./post-info"
import "./style.css"

export default function Blog() {
  return (
    <Page current="blog">
      <Metadata {...blog} />
      <main className="blogIndex">
        <h1>{blog.title}</h1>
        {posts.map(post => (
          <article key={post.path}>
            <Link href={post.path}>
              <div className="blogCover" aria-hidden="true">
                <img className="blogVinyl" src="/river/record.svg" alt="" />
                <img className="blogLabel" src="/river/label-0.svg" alt="" />
                <img className="blogSleeve" src="/sleeves/blue-hour.svg" alt="" />
              </div>
              <div>
                <PostInfo {...post} />
                <h2>{post.headline}</h2>
                <p>{post.description}</p>
              </div>
            </Link>
          </article>
        ))}
      </main>
    </Page>
  )
}
