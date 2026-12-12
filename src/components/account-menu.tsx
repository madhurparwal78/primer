"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Loader2, LogIn, LogOut, Settings, UserRound } from "lucide-react";

/** verified: uses the owner's AI engine; otherwise (signed up without the invite code) the user connects their own. */
export interface Me { id: string; email: string; name: string; role: string; verified?: boolean }

let mePromise: Promise<Me | null> | null = null;
/** GET /api/me once per page load (shared by the header and Settings). Null when signed out or unreachable. */
export function getMe(): Promise<Me | null> {
  mePromise ??= fetch("/api/me", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : { user: null }))
    .then((d: { user?: Me | null }) => d.user ?? null)
    .catch(() => null);
  return mePromise;
}

const AUTH_PAGES = /^\/(login|signup)(\/|$)/;
export const loginHref = () => `/login?next=${encodeURIComponent(location.pathname + location.search)}`;

// ponytail: one fetch wrapper instead of a 401 check in every caller; any same-origin /api call answering 401 sends the
// person to sign in and come back. Auth endpoints and /api/me are exempt (they answer 401 as data, not as "go sign in").
function installUnauthorizedRedirect() {
  const w = window as typeof window & { __primer401?: boolean };
  if (w.__primer401) return;
  w.__primer401 = true;
  const orig = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const res = await orig(input, init);
    // 429 anywhere: one shared "Slow down" notice (components/net-status.tsx) instead of a check in every caller.
    if (res.status === 429) window.dispatchEvent(new CustomEvent("primer:rate-limited", { detail: Number(res.headers.get("retry-after")) || 30 }));
    if (res.status === 401) {
      const url = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url, location.href);
      if (url.origin === location.origin && url.pathname.startsWith("/api/") && !/^\/api\/(auth\/|me$)/.test(url.pathname)
        && !AUTH_PAGES.test(location.pathname)) location.assign(loginHref());
    }
    return res;
  };
}

export function AccountMenu() {
  const path = usePathname();
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    installUnauthorizedRedirect();
    getMe().then(setMe);
    const menu = document.getElementById("account-menu");
    const onToggle = (e: Event) => setOpen((e as ToggleEvent).newState === "open");
    menu?.addEventListener("toggle", onToggle);
    return () => menu?.removeEventListener("toggle", onToggle);
  }, [me]);

  async function signOut() {
    setBusy(true);
    await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}", credentials: "same-origin" }).catch(() => {});
    location.assign("/login");
  }

  if (me === undefined) return <span className="icon-btn" aria-hidden="true"><UserRound size={20} /></span>;
  if (!me) {
    if (AUTH_PAGES.test(path)) return null;
    return <Link className="icon-btn" href="/login" aria-label="Sign in" title="Sign in" data-testid="account-signin"><LogIn size={20} aria-hidden="true" /></Link>;
  }

  return (
    <>
      <button className="icon-btn" popoverTarget="account-menu" data-testid="account-button" aria-label={`Account: ${me.name || me.email}`} title="Account"
        aria-haspopup="true" aria-expanded={open} aria-controls="account-menu">
        <UserRound size={20} aria-hidden="true" />
      </button>
      <div id="account-menu" popover="auto" className="menu account-menu" data-testid="account-menu">
        <div className="account-who">
          <strong>{me.name || me.email}</strong>
          {me.name && <small>{me.email}</small>}
        </div>
        <Link href="/settings" className="menu-item" onClick={() => document.getElementById("account-menu")?.hidePopover()}>
          <Settings size={18} aria-hidden="true" /><span className="menu-text"><strong>Settings</strong></span>
        </Link>
        <button type="button" className="menu-item" onClick={signOut} disabled={busy} data-testid="sign-out">
          {busy ? <Loader2 size={18} className="spin" aria-hidden="true" /> : <LogOut size={18} aria-hidden="true" />}
          <span className="menu-text"><strong>{busy ? "Signing out…" : "Sign out"}</strong></span>
        </button>
      </div>
    </>
  );
}
