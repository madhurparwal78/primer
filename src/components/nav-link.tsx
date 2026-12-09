"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** `name` is the accessible name when the visible label is shortened. */
export function NavLink({ href, label, name = label, icon }: { href: string; label: string; name?: string; icon: React.ReactNode }) {
  const path = usePathname();
  const current = href === "/" ? path === "/" || path.startsWith("/goals") || path.startsWith("/learn") : path.startsWith(href);
  return (
    <Link href={href} aria-current={current ? "page" : undefined} aria-label={name} title={name} className="nav-link">
      {icon}<span aria-hidden="true">{label}</span>
    </Link>
  );
}
