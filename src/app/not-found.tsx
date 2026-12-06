import type { Metadata } from "next";
import Link from "next/link";
import { Compass } from "lucide-react";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <div className="not-found">
      <p className="eyebrow">404</p>
      <h1>This page does not exist</h1>
      <p className="muted">The link may be old, or the goal or card was removed.</p>
      <Link className="btn primary xl" href="/"><Compass size={18} aria-hidden="true" /> Back to learning</Link>
    </div>
  );
}
