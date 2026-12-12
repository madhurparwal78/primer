"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Database, Loader2, Sparkles, Target, TriangleAlert, UserRound } from "lucide-react";
import { THEMES, THEME_KEY, type ThemeId } from "@/components/theme";
import { applyTheme } from "@/components/theme-switcher";
import { bytes, friendlyError, plural } from "@/components/format";
import { getMe, type Me } from "@/components/account-menu";
import { ProfileForm, useProfile } from "@/components/career-profile";
import { AiEngine } from "@/components/ai-engine";
import { ReportedCards } from "@/components/reported-cards";
import { InfoTip } from "@/components/info-tip";
import { PageGuide } from "@/components/page-guide";

interface Storage { goals?: unknown; items?: unknown; curatedItems?: unknown; deepdives?: unknown; animations?: unknown; mediaBytes?: unknown; dbBytes?: unknown }
interface Freed { items?: unknown; deepdives?: unknown; animations?: unknown; cacheRows?: unknown; runs?: unknown; bytes?: unknown }
const n0 = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
const fmt = (n: number) => n.toLocaleString("en-US");
const CONFIRM = "DELETE MY DATA";

async function postJson(url: string, body: unknown) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; freed?: Freed };
  if (!r.ok || d.ok === false) throw new Error(friendlyError(d.error, ""));
  return d;
}

function freedLine(f: Freed | undefined): string {
  const parts = [
    n0(f?.items) ? plural(n0(f?.items), "unused card") : "",
    n0(f?.deepdives) ? plural(n0(f?.deepdives), "article") : "",
    n0(f?.animations) ? plural(n0(f?.animations), "explainer") : "",
    n0(f?.cacheRows) ? plural(n0(f?.cacheRows), "cached search", "cached searches") : "",
    n0(f?.runs) ? plural(n0(f?.runs), "old research log") : "",
  ].filter(Boolean);
  if (!parts.length) return "Nothing to clean up. Everything stored is in use.";
  return `Removed ${parts.join(", ")}${n0(f?.bytes) ? `, freeing ${bytes(n0(f?.bytes))}` : ""}.`;
}

export default function SettingsPage() {
  const [storage, setStorage] = useState<Storage | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [cleanMsg, setCleanMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [wipeText, setWipeText] = useState("");
  const [wiping, setWiping] = useState(false);
  const [wipeMsg, setWipeMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [theme, setTheme] = useState<ThemeId>("system");
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const owner = me?.role === "owner";
  const [profile, setProfile] = useProfile();

  const load = useCallback(() => {
    setLoadError(false);
    fetch("/api/storage")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: Storage) => setStorage(d))
      .catch(() => setLoadError(true));
  }, []);
  useEffect(() => { getMe().then(setMe); }, []);
  // Storage figures and clean up cover the whole instance, so only the owner loads them.
  useEffect(() => { if (owner) load(); }, [owner, load]);
  useEffect(() => {
    const stored = localStorage.getItem(THEME_KEY);
    if (THEMES.some((t) => t.id === stored)) setTheme(stored as ThemeId);
  }, []);

  const choose = (id: ThemeId) => {
    setTheme(id);
    try { localStorage.setItem(THEME_KEY, id); } catch {}
    applyTheme(id);
  };

  async function cleanup() {
    setCleaning(true);
    setCleanMsg(null);
    try {
      const d = await postJson("/api/storage/cleanup", {});
      setCleanMsg({ ok: true, text: freedLine(d.freed) });
      load();
    } catch (e) {
      setCleanMsg({ ok: false, text: (e as Error).message || "Clean up did not finish. Try again." });
    }
    setCleaning(false);
  }

  async function wipe(e: React.FormEvent) {
    e.preventDefault();
    if (wipeText !== CONFIRM) return;
    setWiping(true);
    setWipeMsg(null);
    try {
      await postJson("/api/data/wipe", { confirm: CONFIRM });
      setWipeText("");
      setWipeMsg({ ok: true, text: "Your data is deleted. Your account is still here." });
      if (owner) load();
    } catch (err) {
      setWipeMsg({ ok: false, text: (err as Error).message || "Nothing was deleted. Try again." });
    }
    setWiping(false);
  }

  const s = storage;
  const rows: [string, string][] = s ? [
    ["Goals", fmt(n0(s.goals))],
    ["Cards", fmt(n0(s.items))],
    ["From curated lists", fmt(n0(s.curatedItems))],
    ["Articles", fmt(n0(s.deepdives))],
    ["Explainers", fmt(n0(s.animations))],
    ["Video files", bytes(n0(s.mediaBytes))],
    ["Database", bytes(n0(s.dbBytes))],
  ] : [];

  return (
    <div className="settings">
      <title>Settings · Primer</title>
      <h1 className="page-title">Settings</h1>
      <p className="lede">Set the role you are aiming for, pick a theme, and manage your data.</p>
      <PageGuide page="settings" />

      <section className="panel" aria-labelledby="account-h" data-testid="account-panel">
        <h2 id="account-h"><UserRound size={18} aria-hidden="true" /> Account</h2>
        {me === undefined ? <div className="skeleton list-skel" aria-busy="true" /> : me ? (
          <dl className="account-grid">
            {me.name && <><dt>Name</dt><dd>{me.name}</dd></>}
            <dt>Email</dt><dd data-testid="account-email">{me.email}</dd>
            <dt>Role</dt><dd data-testid="account-role">{me.role === "owner" ? "Owner" : "Member"}</dd>
            <dt>AI</dt><dd data-testid="account-ai">{me.verified === false ? "Unverified: AI features use the AI you connect below" : "Verified: uses this Primer's AI engine"}</dd>
          </dl>
        ) : <p className="muted">Not signed in.</p>}
      </section>

      <section className="panel" id="profile" aria-labelledby="profile-h" data-testid="profile-panel">
        <h2 id="profile-h"><Target size={18} aria-hidden="true" /> What you&apos;re aiming for</h2>
        <p className="muted">Your target role, level and region decide which interview rounds Primer prepares you for.</p>
        {profile === undefined ? <div className="skeleton list-skel" aria-busy="true" /> : <ProfileForm key={profile ? "has" : "none"} initial={profile} flat onSaved={setProfile} />}
      </section>

      {me && <AiEngine owner={owner} verified={me.verified !== false} />}

      {owner && <section className="panel" aria-labelledby="storage-h" data-testid="storage-panel">
        <div className="panel-head">
          <h2 id="storage-h"><Database size={18} aria-hidden="true" /> Storage</h2>
          {s && <span className="meta">{bytes(n0(s.mediaBytes) + n0(s.dbBytes))} total</span>}
        </div>
        {loadError ? (
          <div className="error-box" role="alert">
            <p>Could not read storage. Check that the database is up.</p>
            <button className="btn" onClick={load}>Retry</button>
          </div>
        ) : !s ? (
          <div className="skeleton list-skel" aria-busy="true" />
        ) : (
          <dl className="storage-grid">
            {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
        )}
        <div className="settings-action">
          <div>
            <h3>Clean up unused data<InfoTip tip="settings.cleanup" label="Clean up" /></h3>
            <p className="muted">Removes cards no goal uses, their articles and explainers, expired search results and old research logs. Your goals and progress stay.</p>
          </div>
          <button className="btn" data-testid="cleanup-btn" onClick={cleanup} disabled={cleaning || loadError}>
            {cleaning ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />} {cleaning ? "Cleaning up…" : "Clean up"}
          </button>
        </div>
        <p className={cleanMsg?.ok === false ? "error" : "notice"} role="status" data-testid="cleanup-result" hidden={!cleanMsg}>{cleanMsg?.text}</p>
      </section>}

      {owner && <ReportedCards />}

      <section className="panel" aria-labelledby="theme-h">
        <fieldset className="theme-choices">
          <legend id="theme-h">Theme</legend>
          {THEMES.map((t) => (
            <label key={t.id} className="menu-item">
              <input type="radio" className="sr-only" name="settings-theme" value={t.id} checked={theme === t.id} onChange={() => choose(t.id)} />
              <span className={`swatch swatch-${t.id}`} aria-hidden="true" />
              <span className="menu-text"><strong>{t.label}</strong><small>{t.note}</small></span>
              {theme === t.id && <Check size={18} aria-hidden="true" className="menu-check" />}
            </label>
          ))}
        </fieldset>
      </section>

      <section className="panel danger-zone" aria-labelledby="wipe-h">
        <h2 id="wipe-h"><TriangleAlert size={18} aria-hidden="true" /> Delete all my data</h2>
        <p>This deletes, for your account only:</p>
        <ul className="wipe-list" data-testid="wipe-list">
          <li>Goals and progress (likes and quiz answers too)</li>
          <li>Resume and tailored versions</li>
          <li>Stories</li>
          <li>Mock interviews</li>
          <li>Tests</li>
          <li>Job searches and applications</li>
          <li>Career profile and platform profiles</li>
        </ul>
        <p>Cards and articles no one else uses go with them. Your account stays, so you can sign in and start again. Other people&apos;s data is not touched. This cannot be undone.</p>
        <form onSubmit={wipe} className="wipe-form">
          <label htmlFor="wipe-input">Type <strong className="mono">{CONFIRM}</strong> to confirm</label>
          <input id="wipe-input" data-testid="wipe-input" value={wipeText} onChange={(e) => setWipeText(e.target.value)} autoComplete="off" spellCheck={false} />
          <button className="btn danger" type="submit" data-testid="wipe-btn" disabled={wipeText !== CONFIRM || wiping}>
            {wiping ? "Deleting…" : "Delete my data"}
          </button>
        </form>
        <p className={wipeMsg?.ok === false ? "error" : "notice"} role="status" hidden={!wipeMsg}>{wipeMsg?.text}</p>
      </section>
    </div>
  );
}
