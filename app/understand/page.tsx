import type { Metadata } from "next";
import { Article } from "@/components/article";
import { extractHeadings, readUpdate, updates } from "@/lib/updates";

const meta = updates[0];

export const metadata: Metadata = { title: meta.title };

export default async function UnderstandPage() {
  const markdown = await readUpdate(meta.file);
  return (
    <Article
      meta={meta}
      markdown={markdown.replace(/^# .+\n+/, "")}
      headings={extractHeadings(markdown)}
    />
  );
}
