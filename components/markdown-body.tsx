import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArchitectureFigure } from "@/components/architecture-figure";
import { slugify } from "@/lib/updates";

function headingText(children: React.ReactNode): string {
  if (typeof children === "string") return children;
  if (Array.isArray(children)) return children.map(headingText).join("");
  if (children && typeof children === "object" && "props" in children) {
    const element = children as { props?: { children?: React.ReactNode } };
    return headingText(element.props?.children);
  }
  return "";
}

const components: Components = {
  h2({ children }) {
    const id = slugify(headingText(children));
    return <h2 id={id}>{children}</h2>;
  },
  h3({ children }) {
    const id = slugify(headingText(children));
    return <h3 id={id}>{children}</h3>;
  },
  a({ href, children }) {
    const external = href?.startsWith("http");
    return (
      <a
        href={href}
        {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
      >
        {children}
      </a>
    );
  },
  table({ children }) {
    return (
      <div className="table-wrap">
        <table>{children}</table>
      </div>
    );
  },
  pre({ children }) {
    const child = children as { props?: { className?: string; children?: React.ReactNode } };
    const className = child?.props?.className ?? "";
    const source = headingText(child?.props?.children).replace(/\n$/, "");
    if (className.includes("language-mermaid")) {
      return <ArchitectureFigure />;
    }
    return (
      <pre>
        <code>{source}</code>
      </pre>
    );
  },
  code({ className, children }) {
    if (className) return <code className={className}>{children}</code>;
    return <code>{children}</code>;
  },
};

export function MarkdownBody({ source }: { source: string }) {
  return (
    <div className="prose">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {source}
      </ReactMarkdown>
    </div>
  );
}
