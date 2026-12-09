import Link from "next/link";
import { MarkdownBody } from "@/components/markdown-body";
import type { UpdateMeta } from "@/lib/updates";

export function Article({
  meta,
  markdown,
  headings,
}: {
  meta: UpdateMeta;
  markdown: string;
  headings: { id: string; text: string }[];
}) {
  const index = ["understand", "design", "judge"].indexOf(meta.id);

  return (
    <article className="article">
      <header className="article-hero">
        <p className="kicker">{meta.kicker}</p>
        <h1>{meta.title}</h1>
        <p className="lede">{meta.summary}</p>
        <p className="questions">{meta.questions}</p>
      </header>
      <div className="article-grid">
        <nav className="toc" aria-label="On this page">
          <p>On this page</p>
          <ol>
            {headings.map((heading) => (
              <li key={heading.id}>
                <a href={`#${heading.id}`}>{heading.text}</a>
              </li>
            ))}
          </ol>
        </nav>
        <MarkdownBody source={markdown} />
      </div>
      <footer className="article-pager">
        {index > 0 ? (
          <Link href={["/understand", "/design", "/judge"][index - 1]}>
            Previous update
          </Link>
        ) : (
          <Link href="/">Cover</Link>
        )}
        {index < 2 ? (
          <Link href={["/understand", "/design", "/judge"][index + 1]}>
            Next update
          </Link>
        ) : (
          <Link href="/">Back to the cover</Link>
        )}
      </footer>
    </article>
  );
}
