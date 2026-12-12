"use client";

// Platform profiles hub: every platform comes from the registry (/api/platforms), grouped by how much it matters for
// the user's role, each with its status. One platform opens the three-step page in ./profiles/platform-page.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight, Plus, Search } from "lucide-react";
import { useProfile } from "@/components/career-profile";
import { arr, base, hasContent, obj, Platform, PlatformInfo, readAdded, readChecks, readPlatform, readPlatformProfile, Relevance, remember } from "@/components/profiles/shared";
import { PlatformPage } from "@/components/profiles/platform-page";
import { InfoTip } from "@/components/info-tip";
import { PageGuide } from "@/components/page-guide";

export type { Platform, PlatformInfo, PlatformProfile } from "@/components/profiles/shared";
export { readChecks, readPlatform, readPlatformProfile } from "@/components/profiles/shared";

/** The ranked registry (/api/platforms, for the caller's career profile); null while loading, "error" if unreachable. */
export function usePlatforms() {
  const [list, setList] = useState<PlatformInfo[] | null | "error">(null);
  const load = useCallback(() => {
    setList(null);
    fetch("/api/platforms").then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => setList(arr(obj(d).platforms).map(readPlatform).filter((x): x is PlatformInfo => !!x)), () => setList("error"));
  }, []);
  useEffect(load, [load]);
  return { list, reload: load };
}

/** `/profiles` is the hub; `/profiles?p=<id>` opens one platform. */
export function PlatformProfiles() {
  const { list, reload } = usePlatforms();
  const [career] = useProfile();
  const [sel, setSel] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const read = () => setSel(new URLSearchParams(location.search).get("p"));
    read();
    addEventListener("popstate", read);
    return () => removeEventListener("popstate", read);
  }, []);
  const go = (id: string | null) => { history.pushState(null, "", id ? `/profiles?p=${encodeURIComponent(id)}` : "/profiles"); setSel(id); scrollTo(0, 0); };

  if (list === "error") return (
    <div className="profiles-page" data-testid="profiles"><h1>Profiles</h1>
      <div className="error-box" role="alert"><p>Could not load the platforms. Check your connection, then try again.</p><button type="button" className="btn" onClick={reload}>Try again</button></div>
    </div>
  );
  if (sel === undefined || !list || career === undefined) return <div className="profiles-page" data-testid="profiles"><h1>Profiles</h1><div className="skeleton list-skel" aria-busy="true" /></div>;
  if (sel) {
    const info = list.find((p) => p.id === sel);
    return info ? <PlatformPage key={sel} info={info} onBack={() => go(null)} /> : (
      <div className="profiles-page" data-testid="profiles"><h1>Profiles</h1><p className="error" role="alert">There is no platform called “{sel}”. <a href="/profiles" onClick={(e) => { e.preventDefault(); go(null); }}>See all platforms</a></p></div>
    );
  }
  return <Hub list={list} personal={!!career} open={(id) => { remember(id); go(id); }} />;
}

// Without a career profile the API ranks each platform at its best relevance over all roles, so the notes say "most roles".
const GROUP: Record<Relevance, { title: string; note: string; general: string }> = {
  core: { title: "Core", note: "Recruiters for your role look here first. Start with these.", general: "Recruiters for most roles look here first. Start with these." },
  useful: { title: "Useful", note: "Worth doing once your core profiles are in good shape.", general: "Worth doing once your core profiles are in good shape." },
  optional: { title: "Optional", note: "Less common for your role. Add one if you use it.", general: "Niche or regional. Add one if you use it." },
};

function Hub({ list, personal, open }: { list: PlatformInfo[]; personal: boolean; open: (id: string) => void }) {
  const [added, setAdded] = useState<string[]>([]);
  useEffect(() => setAdded(readAdded()), []);
  const shown = list.filter((p) => p.relevance !== "optional" || added.includes(p.id));
  const rest = list.filter((p) => !shown.includes(p));
  const scores = usePlatformScores(shown.map((p) => p.id));
  const groups = (["core", "useful", "optional"] as const).map((r) => ({ key: r, title: GROUP[r].title, note: personal ? GROUP[r].note : GROUP[r].general, items: shown.filter((p) => p.relevance === r) }));

  return (
    <div className="profiles-page" data-testid="profiles">
      <h1>Profiles</h1>
      <p className="lede">Recruiters look you up on these sites before they open your resume. Pick one and Primer walks you through three steps:</p>
      <ol className="pp-how">
        <li><strong>Bring in your profile.</strong> Paste it or upload a file.</li>
        <li><strong>See what recruiters see.</strong> A score and a list of what to fix.<InfoTip tip="profiles.score" label="Profile score" /></li>
        <li><strong>Improve wording.</strong> Suggestions you copy back to the site.</li>
      </ol>
      <PageGuide page="profiles" />
      {!personal && <p className="notice" data-testid="platforms-generic">These groups are for most roles. <Link href="/settings#profile">Set your target role and region</Link> to see which ones matter most for you.</p>}
      {list.length === 0 && <p className="muted">No platforms are set up on this server yet. Ask whoever runs Primer to check the platform list.</p>}
      {/* Each group keeps the API's ranking order: most relevant for the user's role and region first. */}
      {groups.map((g) => (g.items.length > 0 || (g.key === "optional" && rest.length > 0)) && (
        <section key={g.key} className="pp-group-sec" aria-labelledby={`pp-g-${g.key}`} data-testid={`platform-group-${g.key}`}>
          <h2 id={`pp-g-${g.key}`}>{g.title}</h2>
          <p className="meta">{g.note}</p>
          {g.items.length > 0 && (
            <ul className="pp-list">
              {g.items.map((p) => (
                <li key={p.id}>
                  <a href={`/profiles?p=${encodeURIComponent(p.id)}`} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); open(p.id); }} className="pp-row" data-testid={`platform-${p.id}`}>
                    <span className="pp-row-main">
                      <span className="pp-row-h"><strong>{p.name}</strong><PlatformStatus row={scores?.find((x) => x.platform === p.id)} /></span>
                      <span className="pp-row-why">{p.category}{p.why ? ` · ${p.why}` : ""}</span>
                    </span>
                    <ChevronRight size={18} aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
          )}
          {g.key === "optional" && rest.length > 0 && <AddPlatform rest={rest} open={open} />}
        </section>
      ))}
    </div>
  );
}

function PlatformStatus({ row }: { row?: { has: boolean; score: number | null } }) {
  if (!row) return null;
  const [state, text] = !row.has ? ["new", "Not started"] : row.score === null ? ["imported", "Imported"] : ["scored", `Score ${row.score} / 100`];
  return <span className="pill pp-status" data-state={state} data-testid="platform-status">{text}</span>;
}

function AddPlatform({ rest, open }: { rest: PlatformInfo[]; open: (id: string) => void }) {
  const [q, setQ] = useState("");
  const t = q.trim().toLowerCase();
  const hits = rest.filter((p) => !t || `${p.name} ${p.category}`.toLowerCase().includes(t));
  return (
    <div className="pp-add" data-testid="platform-picker">
      <h3>Add a platform</h3>
      <label className="field pp-search"><span className="sr-only">Find a platform</span>
        <Search size={16} aria-hidden="true" />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${rest.length} platforms`} data-testid="platform-search" />
      </label>
      <ul className="pp-pick" aria-live="polite">
        {hits.map((p) => (
          <li key={p.id}>
            <span className="pp-row-main"><strong>{p.name}</strong><span className="meta">{p.category}{p.why ? ` · ${p.why}` : ""}</span></span>
            <button type="button" className="btn" onClick={() => open(p.id)} aria-label={`Add ${p.name}`} data-testid={`platform-add-${p.id}`}><Plus size={16} aria-hidden="true" /> Add</button>
          </li>
        ))}
        {!hits.length && <li className="muted">No platform matches “{q.trim()}”. Try a shorter word.</li>}
      </ul>
    </div>
  );
}

/** Score per platform id, in the given order: null while loading; score null = profile saved but checks unavailable. */
export function usePlatformScores(ids: string[] | null) {
  const [rows, setRows] = useState<{ platform: Platform; has: boolean; score: number | null }[] | null>(null);
  const key = ids?.join(",");
  useEffect(() => {
    if (key === undefined) return;
    let stop = false;
    Promise.all((key ? key.split(",") : []).map(async (p) => {
      const d = await fetch(base(p)).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const prof = obj(d).profile;
      if (!prof || !hasContent(readPlatformProfile(prof, p))) return { platform: p, has: false, score: null };
      const c = await fetch(`${base(p)}/checks`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
      return { platform: p, has: true, score: c ? readChecks(c).score : null };
    })).then((x) => { if (!stop) setRows(x); });
    return () => { stop = true; };
  }, [key]);
  return rows;
}
