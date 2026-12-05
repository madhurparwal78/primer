import { z } from "zod";
import { createGoalFromJob } from "@/lib/goals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  jobText: z.string().trim().min(50).max(20_000),
  level: z.enum(["beginner", "intermediate", "advanced"]).optional(),
  minutesPerDay: z.number().int().min(5).max(240).optional(),
});

export async function POST(req: Request) {
  if (!req.headers.get("content-type")?.startsWith("application/json")) return Response.json({ error: "expected application/json" }, { status: 415 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  return Response.json({ id: await createGoalFromJob(parsed.data) }, { status: 201 });
}
