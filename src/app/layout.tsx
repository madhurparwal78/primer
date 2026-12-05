import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { LogoMark } from "./_ui/logo";
import { NavLink } from "./_ui/nav-link";
import { ThemeSwitcher } from "./_ui/theme-switcher";
import { themeBootScript } from "./_ui/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Primer", template: "%s · Primer" },
  description: "Learn anything in short, focused sessions: research a goal once, then step through cards that end on purpose.",
  appleWebApp: { capable: true, title: "Primer", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f1e8" },
    { media: "(prefers-color-scheme: dark)", color: "#141311" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body>
        <header className="site-header">
          <Link href="/" className="brand" aria-label="Primer, home">
            <LogoMark />
            <span>Primer</span>
          </Link>
          <nav className="site-nav" aria-label="Main">
            <NavLink href="/">Goals</NavLink>
            <NavLink href="/resume">Resume</NavLink>
            <ThemeSwitcher />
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
