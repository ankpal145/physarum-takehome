import { cacheLife } from "next/cache";
import { readFile } from "node:fs/promises";
import path from "node:path";

export type UpdateId = "understand" | "design" | "judge";

export type UpdateMeta = {
  id: UpdateId;
  file: string;
  kicker: string;
  title: string;
  questions: string;
  href: string;
  summary: string;
};

export const updates: readonly UpdateMeta[] = [
  {
    id: "understand",
    file: "01-understand.md",
    kicker: "Update 1",
    title: "Understand the systems",
    questions: "U1, U2, U3",
    href: "/understand",
    summary:
      "One coding task from the CLI to a pull request, one chat change from git to a running answer, and one production environment for both.",
  },
  {
    id: "design",
    file: "02-design.md",
    kicker: "Update 2",
    title: "Design and extend",
    questions: "E1, I1, B3",
    href: "/design",
    summary:
      "How a Helm change and a CDK change ship the same week, how a guest is isolated without a second virtual machine, and how any task can wait on another.",
  },
  {
    id: "judge",
    file: "03-judge.md",
    kicker: "Update 3",
    title: "Judge an AI answer",
    questions: "J1, J3",
    href: "/judge",
    summary:
      "A deploy-on-merge proposal and a green dashboard, checked against the same files, plus the line that would change an earlier answer.",
  },
];

export async function readUpdate(filename: string): Promise<string> {
  "use cache";
  cacheLife("max");
  const full = path.join(process.cwd(), "updates", filename);
  return readFile(full, "utf8");
}

export function extractHeadings(markdown: string): { id: string; text: string }[] {
  const headings: { id: string; text: string }[] = [];
  for (const line of markdown.split("\n")) {
    const match = /^##\s+(.+)$/.exec(line);
    if (!match) continue;
    const text = match[1].trim();
    headings.push({ id: slugify(text), text });
  }
  return headings;
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
