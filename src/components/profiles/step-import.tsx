"use client";

// Step 1: bring the profile in (a link, paste, upload or type), review the parsed draft, save it.
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ClipboardPaste, FileUp, Loader2, PenLine, Plus, X } from "lucide-react";
import { send } from "@/components/careers";
import { friendlyError } from "@/components/format";
import { clean } from "@/components/text";
import { base, Count, Exp, Field, hasContent, humanize, KIND_OF, obj, PlatformInfo, PlatformProfile, readPlatformProfile, remember, s, strs } from "./shared";

export function ImportStep({ info, saved, onSaved, onNext }: { info: PlatformInfo; saved: PlatformProfile | null; onSaved: (p: PlatformProfile) => void; onNext: () => void }) {
  const [edit, setEdit] = useState<{ p: PlatformProfile; draft: boolean; warnings: string[] } | null>(null);
  const toDraft = (d: PlatformProfile, w: string[]) => setEdit({ p: d, draft: true, warnings: w });

  if (edit) return (
    <ProfileForm info={info} fields={info.fields} init={edit.p} draft={edit.draft} warnings={edit.warnings}
      onCancel={() => setEdit(null)} onSaved={(p) => { remember(info.id); setEdit(null); onSaved(p); }} />
  );
  if (saved) return (
    <div className="pp-step-body">
      <ProfileSummary p={saved} fields={info.fields} />
      <div className="row">
        <button type="button" className="btn primary" onClick={onNext} data-testid="profile-next-checks">Next: see what recruiters see <ArrowRight size={16} aria-hidden="true" /></button>
        <button type="button" className="btn ghost" onClick={() => setEdit({ p: saved, draft: false, warnings: [] })}><PenLine size={16} aria-hidden="true" /> Edit</button>
      </div>
      <details className="more">
        <summary>Changed your profile on {info.name}? Bring it in again</summary>
        <ImportBox info={info} onDraft={toDraft} />
      </details>
    </div>
  );
  return (
    <div className="pp-step-body">
      <ImportBox info={info} onDraft={toDraft} />
      <button type="button" className="btn ghost" onClick={() => setEdit({ p: readPlatformProfile({}, info.id), draft: false, warnings: [] })} data-testid="profile-manual">
        <PenLine size={16} aria-hidden="true" /> Or type it in yourself
      </button>
    </div>
  );
}

function ProfileSummary({ p, fields }: { p: PlatformProfile; fields: Field[] }) {
  const when = Date.parse(p.updatedAt);
  const extra = fields.filter((f) => !(f.key in KIND_OF) && p.extras[f.key]);
  return (
    <div className="pp-summary">
      <p className="kicker">Saved in Primer</p>
      {p.headline && <p className="pp-headline">{p.headline}</p>}
      <p className="meta">
        {[p.location, `${p.experience.length} ${p.experience.length === 1 ? "role" : "roles"}`, `${p.skills.length} ${p.skills.length === 1 ? "skill" : "skills"}`,
          p.openToWork === true ? "Open to work" : null,
          Number.isFinite(when) ? `Updated ${new Date(when).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : null].filter(Boolean).join(" · ")}
      </p>
      {p.about && <p className="pp-about">{p.about}</p>}
      {extra.length > 0 && <dl className="pp-extra">{extra.map((f) => <div key={f.key}><dt>{f.label}</dt><dd>{p.extras[f.key]}</dd></div>)}</dl>}
    </div>
  );
}

const PASTED = "pasted-profile.txt";

function ImportBox({ info, onDraft }: { info: PlatformInfo; onDraft: (d: PlatformProfile, warnings: string[]) => void }) {
  const platform = info.id;
  const [st, setSt] = useState<{ s: "idle" | "uploading" | "error"; msg?: string } | { s: "parsing"; id: string }>({ s: "idle" });
  const [paste, setPaste] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function upload(f: File | undefined) {
    if (!f) return;
    if (!(info.pdf ? /\.(pdf|txt|md)$/i : /\.(txt|md)$/i).test(f.name)) { setSt({ s: "error", msg: info.pdf ? "Use the PDF export, or paste the text." : "Use a .txt file, or paste the text." }); return; }
    if (f.size > 5 * 1024 * 1024) { setSt({ s: "error", msg: "That file is over 5 MB. The limit is 5 MB." }); return; }
    setSt({ s: "uploading" });
    const body = new FormData();
    body.append("file", f);
    try {
      const r = await fetch(`${base(platform)}/import`, { method: "POST", body });
      const d = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!r.ok || !d.id) throw new Error(friendlyError(d.error, r.status === 429 ? "Too many imports today. Try again tomorrow." : "That file could not be read."));
      setSt({ s: "parsing", id: d.id });
    } catch (e) {
      setSt({ s: "error", msg: e instanceof Error && e.message ? e.message : "Could not reach the server." });
    }
    if (input.current) input.current.value = "";
  }

  const [link, setLink] = useState("");
  async function readLink(e: React.FormEvent) {
    e.preventDefault();
    setSt({ s: "uploading" });
    try {
      const r = await fetch(`${base(platform)}/import-link`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: link.trim() }) });
      const d = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!r.ok || !d.id) throw new Error(friendlyError(d.error, r.status === 429 ? "Too many imports today. Try again tomorrow." : "We couldn't read that link."));
      setSt({ s: "parsing", id: d.id });
    } catch (err) {
      setSt({ s: "error", msg: err instanceof Error && err.message ? err.message : "Could not reach the server." });
    }
  }

  const parsing = st.s === "parsing" ? st.id : null;
  useEffect(() => {
    if (!parsing) return;
    let stop = false;
    const tick = async () => {
      const r = await fetch(`${base(platform)}/import/${parsing}`).catch(() => null);
      if (stop || !r) return;
      const d = obj(await r.json().catch(() => ({})));
      if (d.draft && typeof d.draft === "object") {
        stop = true;
        setSt({ s: "idle" });
        onDraft(readPlatformProfile(d.draft, platform), strs(d.warnings));
      } else if (d.status === "failed" || r.status === 404) {
        stop = true;
        setSt({ s: "error", msg: friendlyError(d.error, "We could not find a profile in that file. Try pasting the text.") });
      }
    };
    tick();
    const t = setInterval(tick, 2000);
    return () => { stop = true; clearInterval(t); };
  }, [parsing, platform, onDraft]);

  const busy = st.s === "uploading" || st.s === "parsing";
  return (
    <div className="import pp-import">
      {paste === null ? (
        <>
          <form className="import-link" onSubmit={readLink}>
            <label className="field"><span>Your {info.name} profile link</span>
              <input type="url" inputMode="url" value={link} onChange={(e) => setLink(e.target.value)} disabled={busy} autoComplete="off" spellCheck={false}
                placeholder={`${info.url.replace(/\/$/, "")}/…`} data-testid="profile-link" />
            </label>
            <button type="submit" className="btn primary" disabled={busy || !link.trim()} data-testid="profile-link-submit">{busy ? "Reading…" : "Read my profile"}</button>
          </form>
          <p className="pp-or">Or paste the text</p>
          <button type="button" className="btn import-paste-toggle" disabled={busy} onClick={() => setPaste("")} data-testid="profile-paste">
            <ClipboardPaste size={16} aria-hidden="true" /> Paste my profile text
          </button>
          <p className="pp-or">Or upload a file{info.steps.length > 0 ? `. To get one from ${info.name}:` : ""}</p>
          {info.steps.length > 0 && <ol className="pp-steps">{info.steps.map((t) => <li key={t}>{t}</li>)}</ol>}
          <label className="dropzone" data-busy={busy || undefined}>
            <input ref={input} type="file" className="sr-only" accept={info.pdf ? ".pdf,.txt,.md,application/pdf,text/plain" : ".txt,.md,text/plain"} data-testid="profile-upload" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} />
            {busy ? <Loader2 size={22} className="spin" aria-hidden="true" /> : <FileUp size={22} aria-hidden="true" />}
            <span className="dz-text"><strong>{busy ? "Reading your profile…" : info.pdf ? `Upload the ${info.name} PDF` : "Upload your .txt file"}</strong><small>{info.pdf ? "PDF" : "Text file"} up to 5 MB. We read the text and don&apos;t keep the file.</small></span>
          </label>
        </>
      ) : (
        <form className="import-paste" onSubmit={(e) => {
          e.preventDefault();
          const t = paste.trim();
          if (t.replace(/\s/g, "").length < 50) { setSt({ s: "error", msg: "Paste the whole profile, not just a line or two." }); return; }
          upload(new File([t], PASTED, { type: "text/plain" }));
        }}>
          <label className="field"><span>Profile text</span>
            <textarea rows={8} maxLength={30000} value={paste} onChange={(e) => setPaste(e.target.value)} disabled={busy} data-testid="profile-paste-text"
              placeholder={`Open your ${info.name} profile, select everything from your name down to your skills, copy it and paste it here.`} />
          </label>
          <div className="row">
            <button type="submit" className="btn primary" disabled={busy || !paste.trim()} data-testid="profile-paste-submit">{busy ? "Reading…" : "Read my profile"}</button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setPaste(null)}>Cancel</button>
          </div>
        </form>
      )}
      <p className={st.s === "error" ? "error" : "meta"} role={st.s === "error" ? "alert" : "status"} aria-live="polite" data-testid="profile-import-status">
        {st.s === "uploading" ? "Uploading…" : st.s === "parsing" ? "Reading your profile. This usually takes under a minute." : st.s === "error" ? st.msg : ""}
      </p>
    </div>
  );
}

const splitList = (t: string) => t.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);

function ProfileForm({ info, fields, init, draft, warnings, onCancel, onSaved }: {
  info: PlatformInfo; fields: Field[]; init: PlatformProfile; draft: boolean; warnings: string[]; onCancel: () => void; onSaved: (p: PlatformProfile) => void;
}) {
  const [p, setP] = useState(init);
  const [skills, setSkills] = useState(init.skills.join(", "));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = (q: Partial<PlatformProfile>) => setP((x) => ({ ...x, ...q }));
  const setExp = (i: number, q: Partial<Exp>) => set({ experience: p.experience.map((e, k) => (k === i ? { ...e, ...q } : e)) });
  const setExtra = (k: string, v: string) => set({ extras: { ...p.extras, [k]: v } });
  // Saved values the registry no longer lists stay editable, so nothing is dropped on save.
  const stray = Object.keys(p.extras).filter((k) => !fields.some((f) => f.key === k));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    const extras = Object.fromEntries(Object.entries(p.extras).filter(([, v]) => v.trim()));
    const body = { ...p, extras, skills: splitList(skills), experience: p.experience.filter((x) => x.title || x.company || x.description) };
    const { ok, data } = await send<{ profile?: unknown }>(base(info.id), "PUT", body);
    setBusy(false);
    if (!ok) { setErr(friendlyError(data.error, "Could not save. Try again.")); return; }
    const back = readPlatformProfile(data.profile ?? data, info.id);
    onSaved(hasContent(back) ? back : { ...body, updatedAt: new Date().toISOString() });
  }

  const input = (f: Field) => {
    const val = f.key === "skills" ? skills : f.key in KIND_OF ? s(p[f.key as keyof PlatformProfile]) : p.extras[f.key] ?? "";
    const label = <span>{f.label}{f.required && <small className="pp-req">Required</small>} <Count n={f.kind === "list" ? splitList(val).length : val.length} max={f.max} /></span>;
    switch (f.key in KIND_OF ? f.key : "") {
      case "experience": return (
        <fieldset key={f.key} className="bullets">
          <legend>{f.label}</legend>
          {p.experience.length === 0 && <p className="muted">No roles yet. Press Add role for each job you list on {info.name}.</p>}
          {p.experience.map((x, i) => (
            <div key={i} className="entry pp-exp">
              <div className="grid-2">
                <label className="field"><span>Title</span><input value={x.title} onChange={(e) => setExp(i, { title: e.target.value })} /></label>
                <label className="field"><span>Company</span><input value={x.company} onChange={(e) => setExp(i, { company: e.target.value })} /></label>
              </div>
              <label className="field"><span>Dates</span><input value={x.dates} onChange={(e) => setExp(i, { dates: e.target.value })} placeholder="Mar 2022 – Present" /></label>
              <label className="field"><span>Description</span><textarea rows={3} value={x.description} onChange={(e) => setExp(i, { description: e.target.value })} /></label>
              <button type="button" className="btn ghost" onClick={() => set({ experience: p.experience.filter((_, k) => k !== i) })}><X size={16} aria-hidden="true" /> Remove this role</button>
            </div>
          ))}
          <button type="button" className="btn add" onClick={() => set({ experience: [...p.experience, { title: "", company: "", dates: "", description: "" }] })}><Plus size={16} aria-hidden="true" /> Add role</button>
        </fieldset>
      );
      case "openToWork": return (
        <label key={f.key} className="field">{label}
          <select value={p.openToWork === null ? "" : String(p.openToWork)} onChange={(e) => set({ openToWork: e.target.value === "" ? null : e.target.value === "true" })}>
            <option value="">Not set</option><option value="true">Yes</option><option value="false">No</option>
          </select>
        </label>
      );
      case "skills": return <label key={f.key} className="field">{label}<textarea rows={3} value={skills} onChange={(e) => setSkills(e.target.value)} placeholder="Separate with commas" /></label>;
      case "headline": case "about": case "location": {
        const k = f.key as "headline" | "about" | "location";
        return <label key={k} className="field">{label}{f.kind === "long" ? <textarea rows={6} value={p[k]} onChange={(e) => set({ [k]: e.target.value })} /> : <input value={p[k]} onChange={(e) => set({ [k]: e.target.value })} data-testid={`profile-field-${k}`} />}</label>;
      }
      default: {
        const v = p.extras[f.key] ?? "";
        return (
          <label key={f.key} className="field">{label}
            {f.kind === "long" || f.kind === "list" ? <textarea rows={f.kind === "list" ? 3 : 5} value={v} onChange={(e) => setExtra(f.key, e.target.value)} placeholder={f.kind === "list" ? "Separate with commas" : undefined} data-testid={`profile-field-${f.key}`} />
              : f.kind === "bool" ? <select value={v} onChange={(e) => setExtra(f.key, e.target.value)} data-testid={`profile-field-${f.key}`}><option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option></select>
              : <input value={v} onChange={(e) => setExtra(f.key, e.target.value)} data-testid={`profile-field-${f.key}`} />}
          </label>
        );
      }
    }
  };

  return (
    <form className="pp-form" onSubmit={save} data-testid="profile-form">
      {draft && (
        <div className="import-review" role="region" aria-label="Imported profile" data-testid="profile-draft">
          <strong>Check everything before saving</strong>
          <p>We filled this in from your {info.name} profile. Fix anything we read wrong, then save.</p>
          {warnings.length > 0 && <ul>{warnings.slice(0, 6).map((w, i) => <li key={i}>{clean(w)}</li>)}</ul>}
        </div>
      )}
      {fields.map(input)}
      {stray.length > 0 && (
        <fieldset className="bullets">
          <legend>Other fields</legend>
          {stray.map((k) => <label key={k} className="field"><span>{humanize(k)}</span><input value={p.extras[k]} onChange={(e) => setExtra(k, e.target.value)} /></label>)}
        </fieldset>
      )}
      <div className="row">
        <button type="submit" className="btn primary" disabled={busy} data-testid="profile-save">{busy ? "Saving…" : draft ? "Save this profile" : "Save"}</button>
        <button type="button" className="btn ghost" onClick={onCancel} disabled={busy}>{draft ? "Discard" : "Cancel"}</button>
      </div>
      {err && <p className="error" role="alert">{err}</p>}
    </form>
  );
}
