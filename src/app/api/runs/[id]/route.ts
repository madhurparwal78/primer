import { z } from "zod";
import { q } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return Response.json({ error: "not found" }, { status: 404 });
  const [run] = await q(`SELECT * FROM research_runs WHERE id = $1`, [id]);
  if (!run) return Response.json({ error: "not found" }, { status: 404 });
  return Response.json(run);
}
