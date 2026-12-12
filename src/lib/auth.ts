import { createHash, timingSafeEqual } from "node:crypto";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { config } from "@/lib/config";
import { LOCAL_USER, pool, q } from "@/lib/db";
import { forgetUserAi } from "@/lib/ai-settings";

const sha = (s: string) => createHash("sha256").update(s).digest();
const sameSecret = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));

export const INVITE_REQUIRED = "That invite code isn't right. Check it, or leave it empty to sign up and connect your own AI.";

// Emails that passed the invite check in the sign-up hook, read once by onUserCreated.
// ponytail: in-memory, like the rate limiter (one app process); a sign-up that fails after the hook leaves one entry.
const invited = new Set<string>();
const validInvite = (code: string) => !!config.INVITE_CODE && sameSecret(code.trim().toLowerCase(), config.INVITE_CODE.trim().toLowerCase());

export const googleEnabled = () => !!(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET);

/** Hosts the auth cookies/redirects may be issued for: PUBLIC_URL, localhost, and quick tunnels when no PUBLIC_URL is set. */
function allowedHosts(): string[] {
  const pub = config.PUBLIC_URL ? new URL(config.PUBLIC_URL).host : null;
  // ponytail: quick tunnels get a random *.trycloudflare.com host per restart; set PUBLIC_URL to pin one host.
  return ["localhost:3000", "127.0.0.1:3000", ...(pub ? [pub] : ["*.trycloudflare.com"])];
}

/**
 * New Better Auth user → our `users` row (same id). The first signup with OWNER_EMAIL becomes owner and takes over the
 * single-user era's 'local' data (goals → runs follow, interactions, resume). Re-running is a no-op.
 */
export async function onUserCreated(u: { id: string; email: string }): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('primer-owner'))");
    const ownerEmail = config.OWNER_EMAIL?.toLowerCase();
    const isOwner = !!ownerEmail && u.email.toLowerCase() === ownerEmail &&
      !(await client.query(`SELECT 1 FROM users WHERE role = 'owner'`)).rowCount;
    // Verified (uses the owner's AI engine): signed up with the invite code, or no code is configured, or the owner.
    const verified = !config.INVITE_CODE || invited.delete(u.email.toLowerCase()) || isOwner;
    await client.query(`INSERT INTO users (id, role, verified) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`, [u.id, isOwner ? "owner" : "user", verified]);
    if (isOwner) await claimLocalData(client, u.id);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

export async function claimLocalData(client: { query: (sql: string, p?: unknown[]) => Promise<unknown> }, ownerId: string) {
  await client.query(`UPDATE goals SET user_id = $1 WHERE user_id = $2`, [ownerId, LOCAL_USER]);
  await client.query(`UPDATE interactions SET user_id = $1 WHERE user_id = $2`, [ownerId, LOCAL_USER]);
  await client.query(
    `UPDATE resumes SET user_id = $1 WHERE user_id = $2 AND NOT EXISTS (SELECT 1 FROM resumes WHERE user_id = $1)`, [ownerId, LOCAL_USER]);
}

function build() {
  if (process.env.NODE_ENV === "production" && !config.BETTER_AUTH_SECRET) {
    throw new Error("BETTER_AUTH_SECRET is required in production (openssl rand -base64 32).");
  }
  return betterAuth({
    appName: "Primer",
    secret: config.BETTER_AUTH_SECRET,
    database: pool,
    baseURL: { allowedHosts: allowedHosts(), fallback: config.PUBLIC_URL ?? "http://localhost:3000" },
    trustedOrigins: ["http://localhost:3000", ...(config.PUBLIC_URL ? [new URL(config.PUBLIC_URL).origin] : [])],
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
    // Google sign-in when configured (redirect URI: <PUBLIC_URL>/api/auth/callback/google). A Google signup goes through
    // onUserCreated like any other: unverified when INVITE_CODE is set (it can enter the code later), owner by OWNER_EMAIL.
    ...(googleEnabled() ? { socialProviders: { google: { clientId: config.GOOGLE_CLIENT_ID!, clientSecret: config.GOOGLE_CLIENT_SECRET!, prompt: "select_account" as const } } } : {}),
    // An existing email/password account can also sign in with Google for the same (Google-verified) address.
    account: { accountLinking: { enabled: true, trustedProviders: ["google"] } },
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    // Built-in limiter (sign-in/up have stricter defaults). Memory store: one app process.
    rateLimit: { enabled: process.env.NODE_ENV !== "test", window: 60, max: 60 },
    advanced: {
      // Reached only via 127.0.0.1 or cloudflared, which sets these headers (https → Secure cookies).
      trustedProxyHeaders: true,
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"] },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-up/email" || !config.INVITE_CODE) return;
        // Open signup: no code → an unverified account (it brings its own AI); a wrong code is refused, not downgraded.
        const code = typeof ctx.body?.inviteCode === "string" ? ctx.body.inviteCode.trim() : "";
        if (!code) return;
        if (!validInvite(code)) throw new APIError("FORBIDDEN", { message: INVITE_REQUIRED, error: INVITE_REQUIRED, code: "invite_required" });
        invited.add(String(ctx.body?.email ?? "").trim().toLowerCase());
      }),
    },
    databaseHooks: { user: { create: { after: async (user) => onUserCreated(user) } } },
  });
}

// ponytail: per-process attempt counter; enough to stop guessing the code through this route.
const tries = new Map<string, number[]>();
/** An unverified user enters the invite code later (Settings): true = now verified. At most 5 tries an hour. */
export async function redeemInvite(userId: string, code: string): Promise<boolean | "rate_limited"> {
  const recent = (tries.get(userId) ?? []).filter((t) => Date.now() - t < 3_600_000);
  if (recent.length >= 5) return "rate_limited";
  tries.set(userId, [...recent, Date.now()]);
  if (!validInvite(code)) return false;
  await q(`UPDATE users SET verified = true WHERE id = $1`, [userId]);
  forgetUserAi(userId);
  return true;
}

type Auth = ReturnType<typeof build>;
const g = globalThis as typeof globalThis & { __primerAuth?: Auth };
/** Lazy: `next build` imports routes without runtime secrets. */
export const getAuth = (): Auth => (g.__primerAuth ??= build());
