import { getAuth } from "@/lib/auth";
import { q } from "@/lib/db";
import { config } from "@/lib/config";

/** verified: may use the owner's AI engine (signed up with the invite code, see auth.ts); otherwise brings their own. */
export type SessionUser = { id: string; email: string; name: string; role: "owner" | "user"; verified: boolean };

/** The signed-in user (Better Auth session cookie) with our role, or null. */
export async function currentUser(req: Request): Promise<SessionUser | null> {
  const s = await getAuth().api.getSession({ headers: req.headers });
  if (!s) return null;
  // Self-heal: a users row missing (signup hook failed mid-way) would break every FK insert.
  let [u] = await q<{ role: SessionUser["role"]; verified: boolean }>(`SELECT role, verified FROM users WHERE id = $1`, [s.user.id]);
  if (!u) {
    u = { role: "user", verified: !config.INVITE_CODE }; // as onUserCreated, minus the invite (not known here)
    await q(`INSERT INTO users (id, role, verified) VALUES ($1, 'user', $2) ON CONFLICT (id) DO NOTHING`, [s.user.id, u.verified]);
  }
  return { id: s.user.id, email: s.user.email, name: s.user.name, role: u.role, verified: u.verified || u.role === "owner" };
}
