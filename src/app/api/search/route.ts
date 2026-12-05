import { z } from "zod";
import { hybridSearch } from "@/lib/search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.object({ q: z.string().trim().min(1).max(200), goalId: z.guid().optional() });

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const parsed = Query.safeParse({ q: sp.get("q") ?? "", goalId: sp.get("goalId") || undefined });
  if (!parsed.success) return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  return Response.json({ items: await hybridSearch(parsed.data.goalId ?? null, parsed.data.q) });
}
