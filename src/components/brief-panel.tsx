"use client";

// Company brief for one application: public company info with sources, plus 'Tell me about yourself' and 'Why us'
// drafted from the user's resume. Runs on the worker: POST starts it (202), GET is polled until ready.
import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, Loader2, RotateCcw, Search } from "lucide-react";
import { send } from "@/components/careers";
import { friendlyError } from "@/components/format";
import { when } from "@/components/dashboard";

type Link = { title: string; url: string; date?: string };
type Brief = {
  company: { summary: string; products: string[]; values: string[]; recentNews: Link[]; interviewNotes: string[]; sources: Link[] };
  tellMeAboutYourself: string; whyUs: string; questionsToAsk: string[];
};
type State = { status: "loading" | "none" | "queued" | "running" | "ready" | "failed"; error?: string; result?: Brief };

const s = (x: unknown) => (typeof x === "string" ? x : "");
const obj = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
const strs = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string" && !!v.trim()) : []);
const links = (x: unknown): Link[] => (Array.isArray(x) ? x.map(obj) : []).filter((l) => /^https?:\/\//i.test(s(l.url))).map((l) => ({ title: s(l.title) || s(l.url), url: s(l.url), date: s(l.date) }));
function readBrief(v: unknown): Brief | undefined {
  const o = obj(v), c = obj(o.company);
  if (!Object.keys(o).length) return undefined;
  return {
    company: { summary: s(c.summary), products: strs(c.products), values: strs(c.values), recentNews: links(c.recentNews), interviewNotes: strs(c.interviewNotes), sources: links(c.sources) },
    tellMeAboutYourself: s(o.tellMeAboutYourself), whyUs: s(o.whyUs), questionsToAsk: strs(o.questionsToAsk),
  };
}
/** Speaking time at about 140 words a minute, rounded to 10 seconds. */
export function speakTime(text: string) {
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const sec = Math.max(0, Math.round((words / 140) * 6) * 10);
  return { words, label: sec < 60 ? `about ${sec} s` : `about ${Math.floor(sec / 60)} min${sec % 60 ? ` ${sec % 60} s` : ""}` };
}

export function BriefPanel({ appId, company }: { appId: string; company: string }) {
  const [st, setSt] = useState<State>({ status: "loading" });
  const [tmay, setTmay] = useState("");
  const [why, setWhy] = useState("");
  const [msg, setMsg] = useState("");
  const poll = useRef<() => void>(() => {});

  useEffect(() => {
    let stop = false, t: ReturnType<typeof setTimeout> | undefined;
    const tick = () => fetch(`/api/applications/${appId}/brief`).then((r) => (r.ok ? r.json() : r.status === 404 ? { status: "none" } : Promise.reject(r.status)))
      .then((x: { status?: unknown; error?: unknown; result?: unknown }) => {
        if (stop) return;
        const status = (["none", "queued", "running", "ready", "failed"] as const).find((v) => v === x.status) ?? "none";
        const result = status === "ready" ? readBrief(x.result) : undefined;
        setSt({ status: status === "ready" && !result ? "failed" : status, error: friendlyError(x.error, "Research failed. Try again."), result });
        if (result) { setTmay(result.tellMeAboutYourself); setWhy(result.whyUs); }
        if (status === "queued" || status === "running") t = setTimeout(tick, 2500);
      })
      .catch(() => { if (!stop) setSt({ status: "failed", error: "Could not check on the company brief." }); });
    poll.current = () => { clearTimeout(t); tick(); };
    tick();
    return () => { stop = true; clearTimeout(t); };
  }, [appId]);

  async function start() {
    setMsg("");
    setSt({ status: "queued" });
    const r = await send(`/api/applications/${appId}/brief`, "POST", {});
    if (!r.ok) { setSt({ status: "none" }); setMsg(friendlyError(r.data.error, r.status === 429 ? "You have reached today's limit. Try again tomorrow." : "Could not start the research.")); return; }
    poll.current();
  }

  const head = <h3 id="brief-h" className="section-title">Company brief</h3>;
  if (st.status === "loading") return <section className="drawer-sec" aria-labelledby="brief-h">{head}<div className="skeleton js-chip-skel" aria-busy="true" /></section>;
  if (st.status === "none" || st.status === "failed") return (
    <section className="drawer-sec" aria-labelledby="brief-h">
      {head}
      <p className="meta">Public information about {company || "the company"} with links to every source, plus answers to &lsquo;Tell me about yourself&rsquo; and &lsquo;Why us&rsquo; drafted from your resume.</p>
      {st.status === "failed" && <p className="error" role="alert">{st.error}</p>}
      {msg && <p className="error" role="alert">{msg}</p>}
      <button type="button" className="btn primary brief-start" data-testid="brief-start" onClick={start}>
        {st.status === "failed" ? <><RotateCcw size={16} aria-hidden="true" /> Try again</> : <><Search size={16} aria-hidden="true" /> Research this company</>}
      </button>
    </section>
  );
  if (st.status === "queued" || st.status === "running") return (
    <section className="drawer-sec" aria-labelledby="brief-h">
      {head}
      <p className="js-running" role="status"><Loader2 size={16} className="spin" aria-hidden="true" /> {st.status === "queued" ? "Waiting to start…" : `Reading public pages about ${company || "the company"} and drafting your answers…`}</p>
      <p className="meta">Usually takes a minute or two. You can close this and come back.</p>
    </section>
  );

  const b = st.result!, c = b.company;
  return (
    <section className="drawer-sec brief" aria-labelledby="brief-h" data-testid="brief-ready">
      <div className="brief-head">{head}<button type="button" className="btn ghost" onClick={start}><RotateCcw size={16} aria-hidden="true" /> Research again</button></div>
      {c.summary && <p>{c.summary}</p>}
      <List title="Products" items={c.products} />
      <List title="What they say they value" items={c.values} />
      {c.recentNews.length > 0 && (
        <div><h4>Recent news</h4>
          <ul className="brief-links">{c.recentNews.map((n, i) => (
            <li key={i}><a href={n.url} target="_blank" rel="noopener noreferrer">{n.title}<ExternalLink size={14} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a>{n.date && <span className="meta"> · {when(n.date) || n.date}</span>}</li>
          ))}</ul>
        </div>
      )}
      <List title="What candidates report about interviews" items={c.interviewNotes} />
      <SpeakText label="Tell me about yourself" value={tmay} onChange={setTmay} testid="brief-tmay" />
      <SpeakText label="Why us" value={why} onChange={setWhy} testid="brief-whyus" />
      <List title="Questions to ask them" items={b.questionsToAsk} />
      {c.sources.length > 0 && (
        <details className="more"><summary>Sources ({c.sources.length})</summary>
          <ul className="brief-links">{c.sources.map((x, i) => <li key={i}><a href={x.url} target="_blank" rel="noopener noreferrer">{x.title}<ExternalLink size={14} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a></li>)}</ul>
        </details>
      )}
      <p className="meta">Check anything you plan to say out loud against the sources; public pages go out of date.</p>
    </section>
  );
}

const List = ({ title, items }: { title: string; items: string[] }) => items.length ? <div><h4>{title}</h4><ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul></div> : null;

function SpeakText({ label, value, onChange, testid }: { label: string; value: string; onChange: (v: string) => void; testid: string }) {
  const [copied, setCopied] = useState(false);
  const t = speakTime(value);
  const copy = () => navigator.clipboard?.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {});
  return (
    <div className="apply-field">
      <label className="field"><span>{label}</span>
        <textarea rows={6} value={value} onChange={(e) => onChange(e.target.value)} data-testid={testid} maxLength={6000} />
      </label>
      <div className="row">
        <span className="meta">{t.words} words · {t.label} spoken</span>
        <button type="button" className="btn ghost" onClick={copy}>{copied ? <><Check size={16} aria-hidden="true" /> Copied</> : <><Copy size={16} aria-hidden="true" /> Copy</>}</button>
        <span className="sr-only" role="status">{copied ? "Copied" : ""}</span>
      </div>
    </div>
  );
}
