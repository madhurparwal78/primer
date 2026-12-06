import { getAuth } from "@/lib/auth";
import { q } from "@/lib/db";

export type SessionUser = { id: string; email: string; name: string; role: "owner" | "user" };

/** The signed-in user (Better Auth session cookie) with our role, or null. */
export async function currentUser(req: Request): Promise<SessionUser | null> {
  const s = await getAuth().api.getSession({ headers: req.headers });
  if (!s) return null;
  // Self-heal: a users row missing (signup hook failed mid-way) would break every FK insert.
  let [u] = await q<{ role: SessionUser["role"] }>(`SELECT role FROM users WHERE id = $1`, [s.user.id]);
  if (!u) {
    await q(`INSERT INTO users (id, role) VALUES ($1, 'user') ON CONFLICT (id) DO NOTHING`, [s.user.id]);
    u = { role: "user" };
  }
  return { id: s.user.id, email: s.user.email, name: s.user.name, role: u.role };
}
