"use client";

// "How to use this page": numbered steps from HELP. Collapsed by default; opens by itself only on the first visit to
// Learn home and Jobs. The user's own open/close choice is kept per page in localStorage (primer.guide.<page>).
import { useEffect, useRef, useState } from "react";
import { CircleHelp, X } from "lucide-react";
import { HELP, type HelpPage } from "@/lib/help";

const AUTO_OPEN: readonly HelpPage[] = ["home", "jobs"];
// The Stories intro panel this replaced remembered "closed" under its own key.
const LEGACY_CLOSED: Partial<Record<HelpPage, string>> = { stories: "primer.stories.intro-closed" };

const Steps = ({ steps }: { steps: readonly string[] }) => <ol className="guide-steps">{steps.map((s) => <li key={s}>{s}</li>)}</ol>;

export function PageGuide({ page }: { page: HelpPage }) {
  const [open, setOpen] = useState(false);
  const key = `primer.guide.${page}`;
  useEffect(() => {
    try {
      const v = localStorage.getItem(key) ?? (LEGACY_CLOSED[page] && localStorage.getItem(LEGACY_CLOSED[page]) === "1" ? "closed" : null);
      if (v === "open") setOpen(true);
      else if (v === null && AUTO_OPEN.includes(page)) { setOpen(true); localStorage.setItem(key, "seen"); }
    } catch { /* private mode */ }
  }, [key, page]);
  const g = HELP[page].guide;
  return (
    <details className="page-guide" open={open} onToggle={(e) => setOpen(e.currentTarget.open)} data-testid={`page-guide-${page}`}>
      {/* Only a user's click is remembered; the first-visit auto-open is not. */}
      <summary onClick={(e) => { try { localStorage.setItem(key, (e.currentTarget.parentElement as HTMLDetailsElement).open ? "closed" : "open"); } catch { /* private mode */ } }}>
        <CircleHelp size={16} aria-hidden="true" /> {g.title}
      </summary>
      <Steps steps={g.steps} />
    </details>
  );
}

/** For pages with no room under the title (Feed): a "?" button that opens the same steps in a dialog. */
export function PageGuideButton({ page }: { page: HelpPage }) {
  const ref = useRef<HTMLDialogElement>(null);
  const g = HELP[page].guide;
  const h = `guide-h-${page}`;
  return (
    <>
      <button type="button" className="icon-btn" aria-label={g.title} title={g.title} data-testid={`page-guide-${page}`} onClick={() => ref.current?.showModal()}>
        <CircleHelp size={20} aria-hidden="true" />
      </button>
      <dialog ref={ref} className="sheet guide-dialog" aria-labelledby={h} onClick={(e) => { if (e.target === ref.current) ref.current.close(); }}>
        <div className="sheet-head">
          <h2 id={h}>{g.title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => ref.current?.close()}><X size={20} aria-hidden="true" /></button>
        </div>
        <Steps steps={g.steps} />
      </dialog>
    </>
  );
}
