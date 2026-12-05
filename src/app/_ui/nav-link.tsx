"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  const path = usePathname();
  const current = href === "/" ? path === "/" || path.startsWith("/goals") : path.startsWith(href);
  return <Link href={href} aria-current={current ? "page" : undefined}>{children}</Link>;
}
