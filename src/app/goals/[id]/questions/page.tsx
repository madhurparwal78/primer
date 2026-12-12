"use client";

import { QaThrow, ErrorView } from "@/components/error-view";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Loader2 } from "lucide-react";
import type { InterviewQuestion, QuestionCategory } from "@/lib/types";
import { CATEGORIES, readQuestions } from "@/components/careers";
import { QuestionCard } from "@/components/question-card";
import { clean } from "@/components/text";
import { plural } from "@/components/format";
import { matchSim } from "@/components/sims/logic";
import { SimDialogButton } from "@/components/sims/sims";
import { PageGuide } from "@/components/page-guide";

export default function QuestionsPage() {
  const { id } = useParams<{ id: string }>();
  const [title, setTitle] = useState("");
  const [questions, setQuestions] = useState<InterviewQuestion[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [cat, setCat] = useState<QuestionCategory | "all">("all");

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/goals/${id}/questions`);
      if (r.status === 403 || r.status === 404) { setForbidden(true); return; }
      if (!r.ok) throw new Error(String(r.status));
      setQuestions(readQuestions(((await r.json()) as { questions?: unknown }).questions));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    fetch(`/api/goals/${id}`).then((r) => (r.ok ? r.json() : null)).then((d: { goal?: { title?: string } } | null) => setTitle(clean(d?.goal?.title))).catch(() => {});
  }, [id]);
  // Questions are written by the research job; while there are none yet, check again every 15 seconds.
  useEffect(() => {
    if (!questions || questions.length) return;
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [questions, load]);

  const counts = new Map<string, number>();
  for (const q of questions ?? []) counts.set(q.category, (counts.get(q.category) ?? 0) + 1);
  const shown = (questions ?? []).filter((q) => cat === "all" || q.category === cat);

  if (forbidden) return <ErrorView kind="forbidden" title="These questions are not yours to see" body="Practice questions are private to the account that asked for them." homeLabel="My goals" />;
  return (
    <div className="questions-page">
      <QaThrow />
      <title>{`Practice questions${title ? ` · ${title}` : ""} · Primer`}</title>
      <Link href={`/goals/${id}`} className="back-link"><ArrowLeft size={16} aria-hidden="true" /> {title || "Back to goal"}</Link>
      <h1 className="page-title">Practice questions</h1>
      <p className="lede">Answer each one before you reveal the outline. Mark it Confident or Practice again so the next session knows what to bring back.</p>
      <PageGuide page="questions" />

      {failed && !questions ? (
        <div className="error-box" role="alert"><p>Could not load the questions.</p><button className="btn" onClick={load}>Retry</button></div>
      ) : questions === null ? (
        <div className="skeleton list-skel" aria-busy="true" />
      ) : questions.length === 0 ? (
        <p className="status" role="status"><Loader2 size={16} className="spin" aria-hidden="true" /> No questions yet. They are written while research runs; this page checks again every 15 seconds.</p>
      ) : (
        <>
          <div className="chips cat-chips" role="group" aria-label="Filter by category">
            <button type="button" className="chip" data-testid="category-chip" aria-pressed={cat === "all"} onClick={() => setCat("all")}>All <span className="meta">{questions.length}</span></button>
            {CATEGORIES.filter((c) => counts.get(c.value)).map((c) => (
              <button key={c.value} type="button" className="chip" data-testid="category-chip" data-category={c.value} aria-pressed={cat === c.value} onClick={() => setCat(c.value)}>
                {c.label} <span className="meta">{counts.get(c.value)}</span>
              </button>
            ))}
          </div>
          <p className="meta" role="status">{plural(shown.length, "question")}</p>
          <ol className="q-list">
            {shown.map((q) => {
              const sim = matchSim(q.topic, q.question);
              return <li key={q.id} className="panel q-item"><QuestionCard q={q} goalId={id} />{sim && <SimDialogButton id={sim} />}</li>;
            })}
          </ol>
        </>
      )}
    </div>
  );
}
