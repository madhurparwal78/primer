import { z } from "zod";
import { requestResearch } from "@/lib/research/enqueue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!req.headers.get("content-type")?.startsWith("application/json")) return Response.json({ error: "expected application/json" }, { status: 415 });
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return Response.json({ error: "not found" }, { status: 404 });
  const r = await requestResearch(id);
  if ("error" in r) return Response.json({ error: r.error }, { status: r.status });
  return Response.json({ runId: r.runId }, { status: 202 });
}
