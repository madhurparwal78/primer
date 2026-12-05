import { z } from "zod";
import { getFeed } from "@/lib/feed";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return Response.json({ error: "not found" }, { status: 404 });
  return Response.json({ cards: await getFeed(id) });
}
