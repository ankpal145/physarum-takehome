"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const links = [
  { href: "/understand", label: "Understand" },
  { href: "/design", label: "Design" },
  { href: "/judge", label: "Judge" },
];

export function SiteHeader() {
  const pathname = usePathname();

  return (
    <header className="site-header">
      <div className="site-header-inner">
        <Link href="/" className="brand">
          <span className="brand-mark">PS</span>
          <span>
            <span className="brand-kicker">Physarum Software · final round</span>
            <span className="brand-title">Take-home notes</span>
          </span>
        </Link>
        <nav aria-label="Updates">
          {links.map((link) => {
            const active = pathname === link.href;
            return (
              <Link
                key={link.href}
                href={link.href}
                aria-current={active ? "page" : undefined}
              >
                {link.label}
              </Link>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
