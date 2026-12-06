import { z } from "zod";
import { apiError, authed, notFound, ownsGoal } from "@/lib/http";
import { CATEGORIES, listQuestions } from "@/lib/interview";
import type { QuestionCategory } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** ?category=technical|system_design|behavioral|resume|role. The caller's own questions only. */
export const GET = authed(async (user, req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success || !(await ownsGoal(user.id, id))) return notFound();
  const category = new URL(req.url).searchParams.get("category") || undefined;
  if (category && !CATEGORIES.includes(category as QuestionCategory)) {
    return apiError("invalid_category", 400, `Pick a category: ${CATEGORIES.join(", ")}.`);
  }
  return Response.json({ questions: await listQuestions(user.id, id, category as QuestionCategory | undefined) });
});
