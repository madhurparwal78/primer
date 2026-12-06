import { getResume, ResumeSchema, saveResume } from "@/lib/resume";
import { LOCAL_USER, q } from "@/lib/db";
import { readJson, route } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async () => Response.json(await getResume()));

export const PUT = route(async (req: Request) => {
  const body = await readJson(req, ResumeSchema, {
    name: "Your name can be up to 120 characters.",
    email: "Your email can be up to 200 characters.",
    links: "Links must start with http:// or https:// (up to 10).",
    projects: "Project links must start with http:// or https://.",
    experience: "Some of your experience entries are too long.",
    education: "Some of your education entries are too long.",
    skills: "List up to 100 skills, each up to 60 characters.",
    summary: "Your summary can be up to 2,000 characters.",
  });
  if ("response" in body) return body.response;
  await saveResume(body.data);
  return Response.json({ ok: true });
});

// DELETE is not a "simple" cross-site request (needs a CORS preflight we never grant), so no CSRF check is needed.
export const DELETE = route(async () => {
  await q(`DELETE FROM resumes WHERE user_id = $1`, [LOCAL_USER]);
  return Response.json({ ok: true });
});
