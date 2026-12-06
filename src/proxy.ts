import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";

const PUBLIC_PAGES = new Set(["/login", "/signup"]);
const POST_RATE_PER_MIN = Number(process.env.POST_RATE_PER_MIN) || 120;

// ponytail: in-memory fixed window, one app process; move to Postgres/Redis if the app ever runs >1 replica.
const hits = new Map<string, { n: number; reset: number }>();
function limited(ip: string, now = Date.now()): boolean {
  if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  const h = hits.get(ip);
  if (!h || h.reset < now) {
    hits.set(ip, { n: 1, reset: now + 60_000 });
    return false;
  }
  return ++h.n > POST_RATE_PER_MIN;
}

// Only cloudflared (sets cf-connecting-ip) and this machine reach the app port.
const clientIp = (req: NextRequest) =>
  req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";

/**
 * Optimistic gate (cookie present?): pages → /login?next=…, API → 401. Every API route still verifies the session.
 * Also a per-IP limit on writes.
 */
export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const isApi = pathname.startsWith("/api/");
  if (isApi && req.method !== "GET" && req.method !== "HEAD" && limited(clientIp(req))) {
    return NextResponse.json({ error: "Too many requests. Wait a minute and try again.", code: "rate_limited" }, { status: 429, headers: { "retry-after": "60" } });
  }
  if (PUBLIC_PAGES.has(pathname) || pathname.startsWith("/api/auth/") || pathname === "/api/me") return NextResponse.next();
  if (getSessionCookie(req)) return NextResponse.next();
  if (isApi) return NextResponse.json({ error: "Please sign in.", code: "unauthenticated" }, { status: 401 });
  const login = new URL("/login", req.url);
  login.searchParams.set("next", pathname + search);
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|manifest\\.webmanifest|robots\\.txt|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?|txt)$).*)"],
};
