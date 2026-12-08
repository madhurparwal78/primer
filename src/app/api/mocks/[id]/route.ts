import { z } from "zod";
import { authed, notFound } from "@/lib/http";
import { getMock } from "@/lib/mock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const session = z.guid().safeParse(id).success ? await getMock(user.id, id) : null;
  return session ? Response.json({ session }) : notFound();
});
