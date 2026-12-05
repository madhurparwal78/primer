import type { Metadata, Viewport } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Primer", template: "%s · Primer" },
  description: "Research a learning goal once, then read a short, focused feed that ends on purpose.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f1e8" },
    { media: "(prefers-color-scheme: dark)", color: "#141311" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="site-header">
          <Link href="/" className="brand">Primer</Link>
          <nav className="site-nav" aria-label="Main">
            <Link href="/">Goals</Link>
          </nav>
        </header>
        <main className="container">{children}</main>
        <footer className="site-footer">
          <p>Primer · self-hosted · AGPL-3.0</p>
          <p>Thank you to arXiv for use of its open access interoperability.</p>
        </footer>
      </body>
    </html>
  );
}
