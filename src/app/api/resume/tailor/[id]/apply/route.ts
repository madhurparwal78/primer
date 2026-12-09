import { z } from "zod";
import { q } from "@/lib/db";
import { apiError, authed, notFound, readJson } from "@/lib/http";
import { applyTailor, METRIC_PLACEHOLDER, scoreAccepted } from "@/lib/tailor";
import type { Resume, TailorResult } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  accept: z.array(z.number().int().min(0).max(500)).max(500),
  summary: z.boolean(),
  skills: z.boolean(),
  name: z.string().trim().min(1).max(120).optional(),
  // The user's final text for an accepted bullet (e.g. with "[add metric]" filled in), keyed by bullet index.
  edits: z.record(z.string().regex(/^\d{1,3}$/), z.string().transform((s) => s.replace(/\s+/g, " ").trim().slice(0, 300))).optional(),
});

/** Save a tailored COPY (resume_versions) with the accepted suggestions; the master resume is never touched. */
export const POST = authed(async (user, req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const body = await readJson(req, Body, { accept: "Pick which suggestions to keep.", name: "Name it in 1 to 120 characters." });
  if ("response" in body) return body.response;
  const [job] = await q<{ status: string; resume: Resume; result: TailorResult | null; goal_id: string | null; title: string | null; job_text: string }>(
    `SELECT t.status, t.resume, t.result, t.goal_id, g.title, t.job_text FROM tailor_jobs t LEFT JOIN goals g ON g.id = t.goal_id
      WHERE t.id = $1 AND t.user_id = $2`, [id, user.id]);
  if (!job) return notFound();
  if (job.status !== "ready" || !job.result) return apiError("not_ready", 409, "These suggestions aren't ready yet.");
  if (body.data.accept.some((i) => i >= job.result!.bullets.length)) return apiError("invalid_accept", 400, "Pick which suggestions to keep.");
  const bullets = job.result.bullets.map((b, i) => ({ ...b, after: body.data.edits?.[String(i)] || b.after }));
  if (body.data.accept.some((i) => bullets[i].after.includes(METRIC_PLACEHOLDER))) {
    return apiError("unfilled_placeholder", 400, `Replace "${METRIC_PLACEHOLDER}" with your real number, or leave that suggestion out.`);
  }
  const data = applyTailor(job.resume, { ...job.result, bullets }, body.data.accept, body.data.summary, body.data.skills);
  const firstLine = job.job_text.split("\n").map((l) => l.trim()).find(Boolean) ?? "a job";
  const name = body.data.name ?? `Tailored for ${(job.title ?? firstLine).replace(/^(Prepare for|Interview prep): /, "").slice(0, 100)}`;
  const [row] = await q<{ id: string }>(
    `INSERT INTO resume_versions (user_id, goal_id, name, data) VALUES ($1, $2, $3, $4) RETURNING id`,
    [user.id, job.goal_id, name, JSON.stringify(data)],
  );
  // The recruiter search match of the saved copy (only the accepted suggestions), vs result.scoreBefore.
  const score = scoreAccepted(job.resume, job.job_text, { ...job.result, bullets }, body.data.accept, body.data.summary, body.data.skills);
  return Response.json({ versionId: row.id, score }, { status: 201 });
});
