"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function NavLink({ href, label, icon }: { href: string; label: string; icon: React.ReactNode }) {
  const path = usePathname();
  const current = href === "/" ? path === "/" || path.startsWith("/goals") || path.startsWith("/learn") : path.startsWith(href);
  return (
    <Link href={href} aria-current={current ? "page" : undefined} aria-label={label} className="nav-link">
      {icon}<span aria-hidden="true">{label}</span>
    </Link>
  );
}
