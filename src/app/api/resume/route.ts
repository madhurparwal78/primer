import { z } from "zod";
import { getResume, ResumeSchema, saveResume } from "@/lib/resume";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await getResume());
}

export async function PUT(req: Request) {
  if (!req.headers.get("content-type")?.startsWith("application/json")) return Response.json({ error: "expected application/json" }, { status: 415 });
  const parsed = ResumeSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  await saveResume(parsed.data);
  return Response.json({ ok: true });
}
