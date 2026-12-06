import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound } from "@/lib/http";
import { queueInfo } from "@/lib/research/enqueue";
import type { ResearchProgress } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const [run] = await q<{ status: string; progress: ResearchProgress | null }>(
    `SELECT id, goal_id, status, mode, items_added, items_linked, llm_calls, input_tokens, output_tokens, error, created_at,
            started_at, finished_at, trace, progress
       FROM research_runs WHERE id = $1 AND goal_id IN (SELECT id FROM goals WHERE user_id = $2)`,
    [id, user.id],
  );
  if (!run) return notFound();
  // Queue position / ETA change while the run waits: computed on read, merged into progress.
  if (run.progress && (run.status === "queued" || run.status === "running")) run.progress = { ...run.progress, ...(await queueInfo(id, user.id)) };
  return Response.json(run);
});
