import { z } from "zod";
import { matchResume } from "@/lib/resume";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const goalId = new URL(req.url).searchParams.get("goalId") ?? "";
  if (!z.guid().safeParse(goalId).success) return Response.json({ error: "goal not found" }, { status: 404 });
  const result = await matchResume(goalId);
  if (!result) return Response.json({ error: "goal or resume not found" }, { status: 404 });
  return Response.json(result);
}
