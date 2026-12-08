import { z } from "zod";
import { authed, notFound } from "@/lib/http";
import { getStoryDraft } from "@/lib/stories";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const r = z.guid().safeParse(id).success ? await getStoryDraft(user.id, id) : null;
  return r ? Response.json(r) : notFound();
});
