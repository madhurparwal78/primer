import { z } from "zod";
import { authed, notFound } from "@/lib/http";
import { getTest } from "@/lib/tests";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const attempt = await getTest(user.id, id);
  return attempt ? Response.json({ attempt }) : notFound();
});
