import { z } from "zod";
import { apiError, authed, notFound, readJson } from "@/lib/http";
import { config } from "@/lib/config";
import { getResume } from "@/lib/resume";
import { isPlatform, requestPlatformImport } from "@/lib/platform-profiles";
import { readProfileLink } from "@/lib/profile-link";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * {url}: read the public profile at that link (the platform's own site only, see profile-link.ts), then the same import
 * as an uploaded file: parsed here, leftovers to the worker. 202 {id}; poll GET …/import/[id]. 422 {code: login_wall |
 * unreadable} when the page can't be read, 400 bad_link for a link to another site.
 */
export const POST = authed(async (user, req, { params }: { params: Promise<{ platform: string }> }) => {
  const { platform } = await params;
  if (!isPlatform(platform)) return notFound();
  const body = await readJson(req, z.object({ url: z.string().trim().min(4).max(500) }), { url: "Paste the link to your profile." });
  if ("response" in body) return body.response;
  const r = await readProfileLink(platform, body.data.url);
  if ("error" in r) return apiError(r.code, r.code === "bad_link" ? 400 : 422, r.error);
  if (r.text.replace(/\s/g, "").length < 30) return apiError("unreadable", 422, "That page had almost no text. Paste your profile text instead.");
  const { resume } = await getResume(user.id);
  const job = await requestPlatformImport(user.id, platform, r.text.slice(0, 30_000), resume?.name);
  if (job === "daily_limit") return apiError("daily_limit", 429, `You can import up to ${config.IMPORT_DAILY_CAP} profiles a day. Try again tomorrow.`);
  return Response.json(job, { status: 202 });
});
