import { getProfile, ProfileSchema, saveProfile } from "@/lib/profile";
import { authed, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user) => Response.json({ profile: await getProfile(user.id) }));

export const PUT = authed(async (user, req) => {
  const body = await readJson(req, ProfileSchema, {
    roleFamily: "Pick a role family from the list.",
    roleTitle: "Your target role can be up to 120 characters.",
    level: "Pick a level from the list.",
    region: "Pick India or global.",
    yearsExperience: "Years of experience must be a number from 0 to 60.",
    targetCompanies: "List up to 30 companies, each up to 120 characters.",
    targetDate: "Pick a target date (YYYY-MM-DD).",
    weeklyHours: "Weekly hours must be a number from 1 to 80.",
  });
  if ("response" in body) return body.response;
  return Response.json({ profile: await saveProfile(user.id, body.data) });
});
