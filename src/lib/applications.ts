import { z } from "zod";
import { q } from "@/lib/db";
import { apiError } from "@/lib/http";

export const APP_COLS = `id, company, role, url, status, notes, goal_id AS "goalId", resume_version_id AS "resumeVersionId", updated_at AS "updatedAt", applied_at AS "appliedAt", listing_id AS "listingId"`;

const httpUrl = z.string().trim().max(500).refine((u) => /^https?:\/\/\S+$/i.test(u));
/** PATCH body (every field optional); POST requires company and role. */
export const ApplicationBody = z.object({
  company: z.string().trim().min(1).max(160).optional(),
  role: z.string().trim().min(1).max(160).optional(),
  url: httpUrl.nullable().optional(),
  status: z.enum(["saved", "applied", "interviewing", "offer", "rejected"]).optional(),
  notes: z.string().max(10_000).optional(),
  goalId: z.guid().nullable().optional(),
  resumeVersionId: z.guid().nullable().optional(),
});
export const APP_FIELDS = {
  company: "Add the company name (up to 160 characters).",
  role: "Add the role (up to 160 characters).",
  url: "The link must start with http:// or https://.",
  status: "Pick a status: saved, applied, interviewing, offer or rejected.",
  notes: "Notes can be up to 10,000 characters.",
  goalId: "Pick one of your goals.",
  resumeVersionId: "Pick one of your tailored resumes.",
};

/** goalId / resumeVersionId must be the caller's own: 400 otherwise, else null. */
export async function refsOwned(userId: string, b: { goalId?: string | null; resumeVersionId?: string | null }): Promise<Response | null> {
  if (b.goalId && !(await q(`SELECT 1 FROM goals WHERE id = $1 AND user_id = $2`, [b.goalId, userId])).length) {
    return apiError("invalid_goal_id", 400, APP_FIELDS.goalId);
  }
  if (b.resumeVersionId && !(await q(`SELECT 1 FROM resume_versions WHERE id = $1 AND user_id = $2`, [b.resumeVersionId, userId])).length) {
    return apiError("invalid_resume_version_id", 400, APP_FIELDS.resumeVersionId);
  }
  return null;
}
