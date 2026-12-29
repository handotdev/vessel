import sdk from "vessel-react/package.json" with { type: "json" }
import { siteName } from "./site"
import { blog, siteOrigin, type BlogPost } from "../lib/contents"
import { images } from "../lib/social-images.json"

const cards: Record<string, string> = images

type Props = {
  path: string
  title: string
  description: string
  article?: BlogPost
}

export function Metadata({ path, title, description, article }: Props) {
  const url = siteOrigin + path
  const image = siteOrigin + cards[path]
  const label = article ? title : path === "/" ? siteName + " - " + title : title + " · " + siteName
  return (
    <>
      <title>{label}</title>
      <link rel="canonical" href={url} />
      <meta name="generator" content={"Vessel " + sdk.version} />
      <meta name="description" content={description} />
      <meta property="og:type" content={article ? "article" : "website"} />
      {article && (
        <>
          <meta name="author" content={article.author.name} />
          <meta property="article:author" content={article.author.url} />
          <meta property="article:published_time" content={article.published} />
        </>
      )}
      <meta property="og:site_name" content={siteName} />
      <meta property="og:url" content={url} />
      <meta property="og:title" content={label} />
      <meta property="og:description" content={description} />
      <meta property="og:image" content={image} />
      <meta property="og:image:type" content="image/png" />
      <meta property="og:image:width" content="1200" />
      <meta property="og:image:height" content="630" />
      <meta property="og:image:alt" content={label} />
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:title" content={label} />
      <meta name="twitter:description" content={description} />
      <meta name="twitter:image" content={image} />
      <meta name="twitter:image:alt" content={label} />
      {article && (
        <script type="application/ld+json">
          {JSON.stringify({
            "@context": "https://schema.org",
            "@type": "BlogPosting",
            headline: article.headline,
            description,
            url,
            mainEntityOfPage: url,
            image,
            datePublished: article.published,
            author: { "@type": "Person", name: article.author.name, url: article.author.url },
            publisher: { "@type": "Organization", name: siteName, url: siteOrigin },
            isPartOf: { "@type": "Blog", name: blog.title, url: siteOrigin + blog.path },
          }).replaceAll("<", "\\u003c")}
        </script>
      )}
    </>
  )
}
