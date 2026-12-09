"use client";

import { useEffect, useRef, useState } from "react";
import { ClipboardPaste, FileUp, Loader2 } from "lucide-react";
import { friendlyError } from "@/components/format";

const MAX = 5 * 1024 * 1024;
const OK_EXT = /\.(pdf|docx|txt|md)$/i;

const PASTED = "pasted-resume.txt";
/** Upload a resume file; the backend extracts a draft. Calls onDraft once the draft is ready for review. */
export function ResumeImport({ onDraft, big }: { onDraft: (draft: unknown, warnings: string[], pasted: boolean) => void; big?: boolean }) {
  const [state, setState] = useState<{ s: "idle" | "uploading" | "error"; msg?: string } | { s: "parsing"; id: string; file: string }>({ s: "idle" });
  const [over, setOver] = useState(false);
  const [paste, setPaste] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const pasted = useRef(false);

  async function upload(f: File | undefined) {
    if (!f) return;
    if (!OK_EXT.test(f.name)) { setState({ s: "error", msg: "Use a PDF, Word (.docx), .txt or .md file." }); return; }
    if (f.size > MAX) { setState({ s: "error", msg: `That file is ${(f.size / 1048576).toFixed(1)} MB. The limit is 5 MB.` }); return; }
    setState({ s: "uploading" });
    pasted.current = f.name === PASTED;
    const body = new FormData();
    body.append("file", f);
    try {
      const r = await fetch("/api/resume/import", { method: "POST", body });
      const d = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!r.ok || !d.id) throw new Error(friendlyError(d.error, r.status === 429 ? "Too many imports today. Try again tomorrow." : "That file could not be read. Try another format."));
      setState({ s: "parsing", id: d.id, file: f.name });
    } catch (e) {
      setState({ s: "error", msg: e instanceof Error && e.message ? e.message : "Could not reach the server." });
    }
    if (input.current) input.current.value = "";
  }

  const parsing = state.s === "parsing" ? state.id : null;
  useEffect(() => {
    if (!parsing) return;
    let stop = false;
    const tick = async () => {
      const r = await fetch(`/api/resume/import/${parsing}`).catch(() => null);
      if (stop || !r) return;
      const d = (await r.json().catch(() => ({}))) as { status?: string; error?: string; draft?: unknown; warnings?: unknown };
      if (d.draft && typeof d.draft === "object") {
        stop = true;
        setState({ s: "idle" });
        setPaste(null);
        onDraft(d.draft, Array.isArray(d.warnings) ? d.warnings.filter((w): w is string => typeof w === "string") : [], pasted.current);
      } else if (d.status === "failed" || r.status === 404) {
        stop = true;
        setState({ s: "error", msg: friendlyError(d.error, "We could not read a resume in that file. Try a different format.") });
      }
    };
    tick();
    const t = setInterval(tick, 2000);
    return () => { stop = true; clearInterval(t); };
  }, [parsing, onDraft]);

  const busy = state.s === "uploading" || state.s === "parsing";
  return (
    <div className={big ? "import big" : "import"}>
      <label className="dropzone" data-over={over || undefined} data-busy={busy || undefined}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) upload(e.dataTransfer.files[0]); }}>
        <input ref={input} type="file" className="sr-only" accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
          data-testid="resume-upload" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} />
        {busy ? <Loader2 size={22} className="spin" aria-hidden="true" /> : <FileUp size={22} aria-hidden="true" />}
        <span className="dz-text">
          <strong>{busy ? "Reading your resume…" : "Upload your resume"}</strong>
          <small>PDF, Word, .txt or .md, up to 5 MB. Drop it here or choose a file. We read the text and don&apos;t keep the file.</small>
        </span>
      </label>
      {paste === null
        ? <button type="button" className="btn ghost import-paste-toggle" data-testid="resume-paste" disabled={busy} onClick={() => setPaste("")}><ClipboardPaste size={16} aria-hidden="true" /> Paste text instead</button>
        : (
          <form className="import-paste" onSubmit={(e) => {
            e.preventDefault();
            const t = paste.trim();
            if (t.replace(/\s/g, "").length < 50) { setState({ s: "error", msg: "Paste the whole resume, not just a line or two." }); return; }
            upload(new File([t], PASTED, { type: "text/plain" }));
          }}>
            <label className="field"><span>Resume text</span>
              <textarea rows={10} maxLength={30000} value={paste} onChange={(e) => setPaste(e.target.value)} data-testid="resume-paste-text" placeholder="Paste your resume here: experience, education, skills." disabled={busy} />
            </label>
            <div className="row">
              <button type="submit" className="btn primary" data-testid="resume-paste-submit" disabled={busy || !paste.trim()}>Import text</button>
              <button type="button" className="btn ghost" disabled={busy} onClick={() => setPaste(null)}>Cancel</button>
            </div>
          </form>
        )}
      <p className={state.s === "error" ? "error" : "meta"} role={state.s === "error" ? "alert" : "status"} data-testid="resume-import-status" aria-live="polite">
        {state.s === "uploading" ? "Uploading…" : state.s === "parsing" ? `Reading ${state.file}. This usually takes under a minute.` : state.s === "error" ? state.msg : ""}
      </p>
    </div>
  );
}
