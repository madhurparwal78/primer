import { authed, notFound } from "@/lib/http";
import { isPlatform, platformView } from "@/lib/platforms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** {platform: {id, name, url, category, regions, roleFamilies, whyItMatters, importFormats, importSteps: [{format, steps}], fields, rules: [{id, label, level, why, source}]}}. */
export const GET = authed(async (_user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  return isPlatform(id) ? Response.json({ platform: platformView(id) }) : notFound();
});
