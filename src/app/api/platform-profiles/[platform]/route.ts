import { authed, notFound, readJson } from "@/lib/http";
import { getPlatformProfile, isPlatform, PlatformProfileInput, savePlatformProfile } from "@/lib/platform-profiles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ platform: string }> };

/** {profile: PlatformProfile | null}: the caller's own profile for any registry platform (404 otherwise). */
export const GET = authed(async (user, _req, { params }: Ctx) => {
  const { platform } = await params;
  if (!isPlatform(platform)) return notFound();
  return Response.json({ profile: await getPlatformProfile(user.id, platform) });
});

/** Replace the profile (one per user per platform). `updatedAt` is set by the server. Over-limit text is saved; the checks report it. */
export const PUT = authed(async (user, req, { params }: Ctx) => {
  const { platform } = await params;
  if (!isPlatform(platform)) return notFound();
  const body = await readJson(req, PlatformProfileInput, {
    headline: "The headline can be up to 500 characters.",
    about: "The about/summary text can be up to 6,000 characters.",
    experience: "Add up to 30 roles, each with a title, company, dates and description.",
    skills: "List up to 150 skills, each up to 100 characters.",
    location: "The location can be up to 200 characters.",
    openToWork: "Open to work must be true, false or null.",
    extras: "Add up to 20 extra fields, each up to 1,000 characters.",
  });
  if ("response" in body) return body.response;
  return Response.json({ profile: await savePlatformProfile(user.id, platform, body.data) });
});
