import { q } from "@/lib/db";
import { authed } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user) => {
  const versions = await q(
    `SELECT id, name, goal_id AS "goalId", created_at AS "createdAt" FROM resume_versions WHERE user_id = $1 ORDER BY created_at DESC`,
    [user.id],
  );
  return Response.json({ versions });
});
