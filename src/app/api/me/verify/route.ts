import { z } from "zod";
import { redeemInvite } from "@/lib/auth";
import { apiError, authed, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** {inviteCode}: an account made without the code enters it later → verified (uses the owner's AI engine). */
export const POST = authed(async (user, req) => {
  if (user.verified) return Response.json({ verified: true });
  const body = await readJson(req, z.object({ inviteCode: z.string().trim().min(1).max(200) }));
  if ("response" in body) return body.response;
  const r = await redeemInvite(user.id, body.data.inviteCode);
  if (r === "rate_limited") return apiError("rate_limited", 429, "Too many tries. Try again in an hour.");
  if (!r) return apiError("invite_required", 403, "That invite code isn't right.");
  return Response.json({ verified: true });
});
