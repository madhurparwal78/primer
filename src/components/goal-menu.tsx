"use client";

import { useRef, useState } from "react";
import { MoreHorizontal, RotateCcw, Trash2 } from "lucide-react";
import { bytes, friendlyError, plural } from "./format";

type Action = "reset" | "delete";
interface Freed { items?: unknown; deepdives?: unknown; animations?: unknown; bytes?: unknown }
const n0 = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);

/** Freed counts as one readable line: "12 cards, 2 articles, 1.4 MB". Missing fields are skipped. */
export function freedText(f: Freed | undefined): string {
  const parts = [
    n0(f?.items) ? plural(n0(f?.items), "card") : "",
    n0(f?.deepdives) ? plural(n0(f?.deepdives), "article") : "",
    n0(f?.animations) ? plural(n0(f?.animations), "explainer") : "",
    n0(f?.bytes) ? bytes(n0(f?.bytes)) : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "nothing extra";
}

/** Overflow menu for one goal: reset progress or delete it, each behind a confirm dialog. */
export function GoalMenu({ goalId, title, onDone }: { goalId: string; title: string; onDone: (action: Action, message: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [action, setAction] = useState<Action>("reset");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const menu = `goal-menu-${goalId}`;

  const ask = (a: Action) => {
    document.getElementById(menu)?.hidePopover?.();
    setAction(a);
    setError("");
    dialog.current?.showModal();
  };

  async function confirm() {
    setBusy(true);
    setError("");
    try {
      const r = action === "delete"
        ? await fetch(`/api/goals/${goalId}`, { method: "DELETE" })
        : await fetch(`/api/goals/${goalId}/reset`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; freed?: Freed };
      if (!r.ok || d.ok === false) throw new Error(friendlyError(d.error, action === "delete" ? "The goal could not be deleted." : "Progress could not be reset."));
      dialog.current?.close();
      onDone(action, action === "delete" ? `Deleted. Freed ${freedText(d.freed)}.` : "Progress reset. Your cards are still here.");
    } catch (e) {
      setError(e instanceof Error && e.message && !/fetch/i.test(e.message) ? e.message : "Could not reach the server.");
    }
    setBusy(false);
  }

  const del = action === "delete";
  return (
    <>
      <button className="icon-btn" data-testid="goal-menu" popoverTarget={menu} aria-label={`Options for ${title}`} title="Options">
        <MoreHorizontal size={20} aria-hidden="true" />
      </button>
      <div id={menu} popover="auto" className="menu rail-menu">
        <p className="menu-label">{title}</p>
        <button className="menu-item" data-testid="reset-goal" onClick={() => ask("reset")}>
          <RotateCcw size={18} aria-hidden="true" /><span className="menu-text"><strong>Reset progress</strong><small>Start over, keep the cards</small></span>
        </button>
        <button className="menu-item danger" data-testid="delete-goal" onClick={() => ask("delete")}>
          <Trash2 size={18} aria-hidden="true" /><span className="menu-text"><strong>Delete goal</strong><small>Remove it and its cards</small></span>
        </button>
      </div>
      <dialog ref={dialog} className="sheet confirm" aria-labelledby={`${menu}-h`} data-testid="goal-confirm">
        <h2 id={`${menu}-h`}>{del ? "Delete this goal?" : "Reset progress?"}</h2>
        <p className="confirm-goal">{title}</p>
        {del ? (
          <>
            <p>This removes the goal, its research history, your progress and quiz answers, plus any cards, articles and explainers no other goal uses.</p>
            <p><strong>This cannot be undone.</strong></p>
          </>
        ) : (
          <p>Seen cards, likes, quiz answers and mastery go back to zero. The cards, articles and explainers stay.</p>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row confirm-actions">
          <button className="btn" onClick={() => dialog.current?.close()} autoFocus>Cancel</button>
          <button className={del ? "btn danger" : "btn primary"} data-testid={del ? "confirm-delete" : "confirm-reset"} onClick={confirm} disabled={busy}>
            {busy ? (del ? "Deleting…" : "Resetting…") : del ? "Delete goal" : "Reset progress"}
          </button>
        </div>
      </dialog>
    </>
  );
}
