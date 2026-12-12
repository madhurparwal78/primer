"use client";

// The Board (/board): saved cards and free notes as To explore / In progress / Done columns, a side sheet with a
// note that autosaves and a comment thread, and the Liked list. The status select is the keyboard and touch path;
// pointer drag is a shortcut on top of it.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bookmark, ExternalLink, Loader2, MessageSquare, Plus, Rss, Trash2, X } from "lucide-react";
import type { BoardComment, BoardEntry, BoardLiked, BoardStatus } from "@/lib/types";
import { send } from "@/components/careers";
import { friendlyError, plural } from "@/components/format";
import { httpHref } from "@/lib/safe-url";
import { when } from "@/components/dashboard";
import { InfoTip } from "@/components/info-tip";
import { PageGuide } from "@/components/page-guide";

type Filter = "all" | "saved" | "liked" | "notes";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" }, { value: "saved", label: "Saved" }, { value: "liked", label: "Liked" }, { value: "notes", label: "My notes" },
];
const COLUMNS: { value: BoardStatus; label: string }[] = [
  { value: "todo", label: "To explore" }, { value: "doing", label: "In progress" }, { value: "done", label: "Done" },
];
type Goal = { id: string; title: string };
/** `removed`: the admin removed the card's item; url and summary are null but the note and comments stay. */
type Entry = BoardEntry & { removed?: boolean };
type Board = { entries: Entry[]; liked: BoardLiked[] };
type EntryPatch = { title?: string; status?: BoardStatus; note?: string; position?: number };

/** "example.com" for a card's link, or the raw source when there is no link. */
const sourceOf = (e: { url: string | null; source?: string | null }) => {
  try { return e.url ? new URL(e.url).hostname.replace(/^www\./, "") : e.source ?? ""; } catch { return e.source ?? ""; }
};
/** Drops a leading breadcrumb path ("Docs > Guides > ") some sources put in front of the summary. */
const cleanSummary = (s: string | null) => s?.replace(/^(?:[^>\n]{1,80}\s>\s)+/, "").trim() || null;
const saveItem = (goalId: string, itemId: string) => send("/api/interactions", "POST", { goalId, itemId, kind: "save" });

export function BoardView() {
  const [filter, setFilter] = useState<Filter>("all");
  const [goalId, setGoalId] = useState("");
  const [goals, setGoals] = useState<Goal[]>([]);
  const [board, setBoard] = useState<Board | null>(null);
  const [failed, setFailed] = useState(false);
  const [msg, setMsg] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);

  const loadSeq = useRef(0);
  const load = useCallback(() => {
    setFailed(false);
    const n = ++loadSeq.current;
    const qs = new URLSearchParams({ filter, ...(goalId ? { goalId } : {}) });
    fetch(`/api/board?${qs}`).then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: Partial<Board>) => { if (n === loadSeq.current) setBoard({ entries: d.entries ?? [], liked: d.liked ?? [] }); })
      .catch(() => { if (n === loadSeq.current) setFailed(true); });
  }, [filter, goalId]);
  useEffect(load, [load]);
  useEffect(() => {
    fetch("/api/goals").then((r) => (r.ok ? r.json() : null))
      .then((d: { goals?: Goal[] } | null) => setGoals(d?.goals ?? [])).catch(() => {});
  }, []);

  const replace = (e: Entry) => setBoard((b) => b && { ...b, entries: b.entries.map((x) => (x.id === e.id ? e : x)) });
  // Per-entry request counter: a response only lands if no newer PATCH for that entry was sent after it, and then
  // only the fields it changed are merged, so a slow reply never overwrites newer local state.
  const seq = useRef(new Map<string, number>());
  const patch = async (id: string, body: EntryPatch) => {
    const n = (seq.current.get(id) ?? 0) + 1;
    seq.current.set(id, n);
    const { ok, data } = await send<{ entry?: Entry }>(`/api/board/entries/${id}`, "PATCH", body);
    if (!ok) { setMsg(friendlyError(data.error, "Could not save that change.")); return false; }
    const got = data.entry;
    if (got && seq.current.get(id) === n) {
      const fresh: Partial<Entry> = { updatedAt: got.updatedAt };
      if (body.title !== undefined) fresh.title = got.title;
      if (body.status !== undefined) fresh.status = got.status;
      if (body.note !== undefined) fresh.note = got.note;
      setBoard((b) => b && { ...b, entries: b.entries.map((x) => (x.id === id ? { ...x, ...fresh } : x)) });
    }
    return true;
  };

  // Moves a card to a column (before `beforeId`, or to the end) and stores 0..n positions for that column.
  const move = (id: string, status: BoardStatus, beforeId: string | null) => {
    if (!board || id === beforeId) return;
    const card = board.entries.find((e) => e.id === id);
    if (!card) return;
    const col = board.entries.filter((e) => e.status === status && e.id !== id);
    const at = beforeId ? col.findIndex((e) => e.id === beforeId) : -1;
    col.splice(at < 0 ? col.length : at, 0, { ...card, status });
    const rest = board.entries.filter((e) => e.status !== status && e.id !== id);
    setBoard({ ...board, entries: [...rest, ...col] });
    // ponytail: one PATCH per card in the column; a bulk reorder endpoint if columns grow past a few dozen.
    void Promise.all(col.map((e, i) => patch(e.id, e.id === id ? { status, position: i } : { position: i }))).then((oks) => {
      if (oks.every(Boolean)) return;
      load();
      setMsg("Could not move that card, so the Board was reloaded. Try again.");
    });
  };

  const remove = async (id: string) => {
    const { ok, data } = await send(`/api/board/entries/${id}`, "DELETE");
    if (!ok) { setMsg(friendlyError(data.error, "Could not remove that card.")); return; }
    setOpen(null);
    setBoard((b) => b && { ...b, entries: b.entries.filter((e) => e.id !== id) });
  };

  const resave = async (e: Entry) => {
    if (!e.goalId || !e.itemId) return;
    const { ok, data } = await saveItem(e.goalId, e.itemId);
    if (ok) replace({ ...e, saved: true });
    else setMsg(friendlyError(data.error, "Could not save that card."));
  };

  const saveLiked = async (l: BoardLiked) => {
    if (!l.goalId) return;
    const { ok, data } = await saveItem(l.goalId, l.itemId);
    if (ok) setBoard((b) => b && { ...b, liked: b.liked.map((x) => (x.itemId === l.itemId ? { ...x, saved: true } : x)) });
    else setMsg(friendlyError(data.error, "Could not save that card."));
  };

  const created = (e: Entry) => {
    setAdding(false);
    if (filter === "saved" || filter === "liked") setFilter("all");
    else setBoard((b) => b && { ...b, entries: [e, ...b.entries] });
  };

  const openEntry = board?.entries.find((e) => e.id === open);
  const empty = board && (filter === "liked" ? !board.liked.length : !board.entries.length);

  return (
    <div className="nb-page">
      <div className="nb-head">
        <div>
          <h1 className="page-title">Board</h1>
          <p className="lede">Everything you saved, with your notes and comments. Move cards along as you work through them.<InfoTip tip="board.columns" label="Columns" /></p>
          <PageGuide page="board" />
        </div>
        <button type="button" className="btn primary" data-testid="nb-new" aria-expanded={adding} onClick={() => setAdding((a) => !a)}>
          <Plus size={18} aria-hidden="true" /> New note
        </button>
      </div>

      <div className="nb-filters">
        <div className="nb-chips" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button key={f.value} type="button" aria-pressed={filter === f.value} data-testid={`nb-filter-${f.value}`} onClick={() => setFilter(f.value)}>{f.label}</button>
          ))}
        </div>
        <label className="field nb-goal"><span className="sr-only">Goal</span>
          <select value={goalId} aria-label="Goal" onChange={(e) => setGoalId(e.target.value)}>
            <option value="">All goals</option>
            {goals.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
          </select>
        </label>
      </div>

      {adding && <NewNote goalId={goalId} onCreated={created} onCancel={() => setAdding(false)} />}
      {msg && <p className="error" role="alert">{msg}</p>}

      {failed && !board ? (
        <div className="error-box" role="alert"><p>Could not load your Board.</p><button type="button" className="btn" onClick={load}>Retry</button></div>
      ) : !board ? (
        <div className="nb-cols" aria-busy="true" aria-label="Loading your Board">
          {COLUMNS.map((c) => <div key={c.value} className="skeleton nb-skel" />)}
        </div>
      ) : empty ? (
        <div className="panel nb-empty" data-testid="nb-empty">
          {filter === "notes" ? <p>No notes yet. Use New note to write one.</p>
            : filter === "liked" ? <p>Cards you like in the feed show up here.</p>
            : <p>Cards you save in the feed, or mark Explore later, land here.</p>}
          <Link className="btn" href="/">Go to Learn</Link>
        </div>
      ) : filter === "liked" ? (
        <ul className="nb-liked" data-testid="nb-liked">
          {board.liked.map((l) => (
            <li key={l.itemId} className="nb-card">
              {httpHref(l.url) ? <a className="nb-title" href={httpHref(l.url)} target="_blank" rel="noopener noreferrer">{l.title}</a> : <strong className="nb-title">{l.title}</strong>}
              <span className="meta">{sourceOf(l)}</span>
              {cleanSummary(l.summary) && <p className="nb-preview">{cleanSummary(l.summary)}</p>}
              {l.saved ? <span className="pill">Saved</span> : (
                <button type="button" className="btn ghost nb-save" disabled={!l.goalId} onClick={() => saveLiked(l)}>
                  <Bookmark size={16} aria-hidden="true" /> Save
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="nb-cols">
          {COLUMNS.map((c) => {
            const cards = board.entries.filter((e) => e.status === c.value);
            return (
              <section key={c.value} className="nb-col" aria-labelledby={`nb-col-${c.value}`} data-testid={`nb-col-${c.value}`}
                onDragOver={(e) => { if (dragId) e.preventDefault(); }}
                onDrop={(e) => { e.preventDefault(); if (dragId) move(dragId, c.value, null); setDragId(null); }}>
                <h2 id={`nb-col-${c.value}`} className="nb-col-h">{c.label} <span className="meta">{cards.length}</span></h2>
                <ul>
                  {!cards.length && <li className="nb-col-empty">Drag a card here or change its status.</li>}
                  {cards.map((e) => (
                    <Card key={e.id} e={e} dragging={dragId === e.id} onOpen={() => setOpen(e.id)} onStatus={(s) => move(e.id, s, null)}
                      onDragStart={() => setDragId(e.id)} onDragEnd={() => setDragId(null)}
                      onDropBefore={() => { if (dragId) move(dragId, c.value, e.id); setDragId(null); }} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}

      {openEntry && (
        <EntrySheet key={openEntry.id} e={openEntry} onClose={() => setOpen(null)} onPatch={(b) => patch(openEntry.id, b)}
          onComments={(n) => replace({ ...openEntry, commentCount: n })} onRemove={() => remove(openEntry.id)} onSave={() => resave(openEntry)} />
      )}
    </div>
  );
}

function Card({ e, dragging, onOpen, onStatus, onDragStart, onDragEnd, onDropBefore }: {
  e: Entry; dragging: boolean; onOpen: () => void; onStatus: (s: BoardStatus) => void;
  onDragStart: () => void; onDragEnd: () => void; onDropBefore: () => void;
}) {
  const src = e.itemId ? sourceOf(e) : "Note";
  return (
    <li className="nb-card" draggable data-dragging={dragging || undefined} data-testid="nb-card"
      onDragStart={(ev) => { ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", e.id); onDragStart(); }}
      onDragEnd={onDragEnd}
      onDrop={(ev) => { ev.preventDefault(); ev.stopPropagation(); onDropBefore(); }}
      onClick={(ev) => { if (!(ev.target as HTMLElement).closest("button, select, a, label")) onOpen(); }}>
      <button type="button" className="nb-title" onClick={onOpen}>{e.title}</button>
      <p className="meta nb-meta">
        {[src, e.goalTitle].filter(Boolean).join(" · ")}
        {e.removed ? <span className="pill">Card removed</span> : e.itemId && !e.saved && <span className="pill">Not saved</span>}
      </p>
      {e.note && <p className="nb-preview">{e.note}</p>}
      <div className="nb-card-foot">
        <span className="meta nb-count" aria-label={plural(e.commentCount, "comment")}>
          <MessageSquare size={14} aria-hidden="true" /> {e.commentCount}
        </span>
        <label className="field"><span className="sr-only">Status</span>
          <select value={e.status} aria-label={`Status of ${e.title}`} onChange={(ev) => onStatus(ev.target.value as BoardStatus)}>
            {COLUMNS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </label>
      </div>
    </li>
  );
}

function NewNote({ goalId, onCreated, onCancel }: { goalId: string; onCreated: (e: Entry) => void; onCancel: () => void }) {
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setErr("");
    const { ok, data } = await send<{ entry?: Entry }>("/api/board/notes", "POST", { title: title.trim(), note, ...(goalId ? { goalId } : {}) });
    setBusy(false);
    if (ok && data.entry) onCreated(data.entry);
    else setErr(friendlyError(data.error, "Could not add that note."));
  }
  return (
    <form className="panel nb-new" onSubmit={submit} aria-label="New note" data-testid="nb-new-form">
      <label className="field"><span>Title</span>
        <input required maxLength={300} value={title} autoFocus onChange={(e) => setTitle(e.target.value)} placeholder="What do you want to remember?" />
      </label>
      <label className="field"><span>Note <span className="muted">(optional)</span></span>
        <textarea rows={3} maxLength={20000} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {err && <p className="error" role="alert">{err}</p>}
      <div className="row">
        <button type="submit" className="btn primary" disabled={busy || !title.trim()}>{busy ? "Adding…" : "Add note"}</button>
        <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function EntrySheet({ e, onClose, onPatch, onComments, onRemove, onSave }: {
  e: Entry; onClose: () => void; onPatch: (b: EntryPatch) => Promise<boolean>;
  onComments: (n: number) => void; onRemove: () => void; onSave: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(e.title);
  const [note, setNote] = useState(e.note);
  const [noteState, setNoteState] = useState<"" | "saving" | "saved" | "failed">("");
  const [comments, setComments] = useState<BoardComment[] | null>(null);
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<string | null>(null);

  useEffect(() => { ref.current?.showModal(); }, []);
  useEffect(() => {
    fetch(`/api/board/entries/${e.id}/comments`).then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: { comments?: BoardComment[] }) => setComments(d.comments ?? []))
      .catch(() => { setComments([]); setErr("Could not load comments."); });
  }, [e.id]);
  useEffect(() => { if (!confirm) return; const t = setTimeout(() => setConfirm(false), 5000); return () => clearTimeout(t); }, [confirm]);

  const onPatchRef = useRef(onPatch);
  useEffect(() => { onPatchRef.current = onPatch; }, [onPatch]);
  const inFlight = useRef(false);
  // One note PATCH at a time: text typed while one is in flight is sent right after it, latest text only.
  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (inFlight.current || pending.current === null) return;
    while (pending.current !== null) {
      const n = pending.current;
      pending.current = null;
      inFlight.current = true;
      setNoteState("saving");
      const ok = await onPatchRef.current({ note: n });
      inFlight.current = false;
      if (!ok) { pending.current ??= n; setNoteState("failed"); return; }
    }
    setNoteState("saved");
  }, []);
  // Save an unsaved note if the sheet unmounts mid-debounce.
  useEffect(() => () => { void flush(); }, [flush]);

  const type = (v: string) => {
    setNote(v);
    pending.current = v;
    setNoteState("");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 800);
  };

  async function addComment(ev: React.FormEvent) {
    ev.preventDefault();
    const body = draft.trim();
    if (!body) return;
    setErr("");
    const { ok, data } = await send<{ comment?: BoardComment }>(`/api/board/entries/${e.id}/comments`, "POST", { body });
    if (!ok || !data.comment) { setErr(friendlyError(data.error, "Could not add that comment.")); return; }
    const next = [...(comments ?? []), data.comment];
    setComments(next);
    onComments(next.length);
    setDraft("");
  }
  async function deleteComment(id: string) {
    const { ok, data } = await send(`/api/board/comments/${id}`, "DELETE");
    if (!ok) { setErr(friendlyError(data.error, "Could not delete that comment.")); return; }
    const next = (comments ?? []).filter((c) => c.id !== id);
    setComments(next);
    onComments(next.length);
  }

  const feedHref = e.itemId && e.goalId && !e.removed ? `/goals/${e.goalId}/feed` : null;
  const url = httpHref(e.url);
  const summary = cleanSummary(e.summary);
  const canSave = !!e.itemId && !e.saved && !e.removed;

  return (
    <dialog ref={ref} className="drawer nb-sheet" aria-labelledby="nb-sheet-h" data-testid="nb-sheet"
      onClose={() => { void flush(); onClose(); }}
      onClick={(ev) => { if (ev.target === ref.current) ref.current?.close(); }}>
      <div className="drawer-body">
        <div className="drawer-head">
          <div>
            {e.itemId ? <h2 id="nb-sheet-h">{e.title}</h2> : (
              <label className="field"><span id="nb-sheet-h" className="sr-only">Note title</span>
                <input className="nb-title-input" aria-labelledby="nb-sheet-h" maxLength={300} value={title} onChange={(ev) => setTitle(ev.target.value)}
                  onBlur={() => { const t = title.trim(); if (t && t !== e.title) void onPatch({ title: t }); else setTitle(e.title); }} />
              </label>
            )}
            <p className="meta">{[e.itemId ? sourceOf(e) : "Note", e.goalTitle, `updated ${when(e.updatedAt)}`].filter(Boolean).join(" · ")}</p>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => ref.current?.close()}><X size={20} aria-hidden="true" /></button>
        </div>

        {e.removed && <p className="nb-removed" role="note">This card was removed. Your note and comments are kept.</p>}
        {summary && <p className="nb-summary">{summary}</p>}
        {(url || feedHref || canSave) && (
          <div className="row">
            {url && <a className="btn ghost" href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} aria-hidden="true" /> Open original</a>}
            {feedHref && <Link className="btn ghost" href={feedHref}><Rss size={16} aria-hidden="true" /> Open in feed</Link>}
            {canSave && (
              <button type="button" className="btn ghost" disabled={!e.goalId} onClick={onSave}><Bookmark size={16} aria-hidden="true" /> Save</button>
            )}
          </div>
        )}

        <div className="drawer-sec">
          <label className="field"><span>Your note</span>
            <textarea rows={6} maxLength={20000} value={note} data-testid="nb-note" onChange={(ev) => type(ev.target.value)}
              onBlur={() => void flush()} placeholder="What stood out, what to try, questions to follow up…" />
          </label>
          <p className="meta nb-saving" aria-live="polite">
            {noteState === "saving" ? "Saving…" : noteState === "saved" ? "Saved" : noteState === "failed" ? <span className="error">Not saved. Keep typing to retry.</span> : ""}
          </p>
        </div>

        <section className="drawer-sec" aria-labelledby="nb-comments-h">
          <h3 id="nb-comments-h" className="nb-sec-h">Comments</h3>
          {comments === null ? <p className="meta"><Loader2 size={14} className="spin" aria-hidden="true" /> Loading…</p> : (
            <ul className="nb-comments" data-testid="nb-comments">
              {comments.map((c) => (
                <li key={c.id}>
                  <div>
                    <p>{c.body}</p>
                    <span className="meta">{when(c.createdAt, true)}</span>
                  </div>
                  <button type="button" className="icon-btn danger" aria-label="Delete comment" onClick={() => deleteComment(c.id)}>
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form className="nb-comment-form" onSubmit={addComment}>
            <label className="field"><span className="sr-only">Add a comment</span>
              <input maxLength={2000} value={draft} placeholder="Add a comment" aria-label="Add a comment" onChange={(ev) => setDraft(ev.target.value)} />
            </label>
            <button type="submit" className="btn" disabled={!draft.trim()}>Add</button>
          </form>
          {err && <p className="error" role="alert">{err}</p>}
        </section>

        <button type="button" className={confirm ? "btn danger nb-remove" : "btn ghost nb-remove"} data-testid="nb-remove"
          onClick={() => { if (!confirm) { setConfirm(true); return; } pending.current = null; clearTimeout(timer.current); onRemove(); }}>
          <Trash2 size={16} aria-hidden="true" /> {confirm ? (e.itemId ? "Remove and unsave" : "Delete note") : "Remove from Board"}
        </button>
      </div>
    </dialog>
  );
}
