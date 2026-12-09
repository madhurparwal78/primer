import { config } from "@/lib/config";
import { apiError, authed } from "@/lib/http";
import { getResume } from "@/lib/resume";
import { requestStoryDraft } from "@/lib/stories";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Queue STAR story drafts from the saved resume. 202 {id}; drafts are only saved when the user saves them. */
export const POST = authed(async (user) => {
  const { resume } = await getResume(user.id);
  if (!resume) return apiError("no_resume", 404, "Add your resume first, then draft stories from it.");
  const r = await requestStoryDraft(user.id, resume);
  if (r === "daily_limit") return apiError("daily_limit", 429, `You can draft stories up to ${config.STORY_DRAFT_DAILY_CAP} times a day. Try again tomorrow.`);
  return Response.json(r, { status: 202 });
});
