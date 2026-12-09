import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { BookText, Briefcase, Compass, FileText, IdCard, MessagesSquare, Settings, SquareKanban, TrendingUp } from "lucide-react";
import { LogoMark } from "@/components/logo";
import { NavLink } from "@/components/nav-link";
import { ThemeSwitcher } from "@/components/theme-switcher";
import { AccountMenu } from "@/components/account-menu";
import { themeBootScript } from "@/components/theme";
import { NetStatus } from "@/components/net-status";
import { QaThrow } from "@/components/error-view";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Primer", template: "%s · Primer" },
  description: "Learn anything in short, focused sessions: say what you want to learn, then swipe through cards that end on purpose.",
  appleWebApp: { capable: true, title: "Primer", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f6f3" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0c0e" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${GeistSans.variable} ${GeistMono.variable}`}>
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
            <div className="nav-links">
              <NavLink href="/" label="Learn" icon={<Compass size={18} aria-hidden="true" />} />
              <NavLink href="/board" label="Board" icon={<SquareKanban size={18} aria-hidden="true" />} />
              <NavLink href="/resume" label="Resume" icon={<FileText size={18} aria-hidden="true" />} />
              <NavLink href="/profiles" label="Profiles" icon={<IdCard size={18} aria-hidden="true" />} />
              <NavLink href="/jobs" label="Jobs" icon={<Briefcase size={18} aria-hidden="true" />} />
              <NavLink href="/trends" label="Trends" icon={<TrendingUp size={18} aria-hidden="true" />} />
              <NavLink href="/stories" label="Stories" icon={<BookText size={18} aria-hidden="true" />} />
              <NavLink href="/mock" label="Mock" name="Mock interview" icon={<MessagesSquare size={18} aria-hidden="true" />} />
              <NavLink href="/settings" label="Settings" icon={<Settings size={18} aria-hidden="true" />} />
            </div>
            <ThemeSwitcher />
            <AccountMenu />
          </nav>
        </header>
        <NetStatus />
        <QaThrow at="root" />
        <main className="container">{children}</main>
        <footer className="site-footer">
          <p>Primer · self-hosted · AGPL-3.0</p>
          <p>Thank you to arXiv for use of its open access interoperability.</p>
        </footer>
      </body>
    </html>
  );
}
