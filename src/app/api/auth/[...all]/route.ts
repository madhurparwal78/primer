import { getAuth } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Better Auth: /api/auth/sign-up/email {name, email, password, inviteCode}, /sign-in/email, /sign-out, /get-session, …
export const GET = (req: Request) => getAuth().handler(req);
export const POST = (req: Request) => getAuth().handler(req);
