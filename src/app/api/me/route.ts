import { route } from "@/lib/http";
import { currentUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** {user: {id, email, name, role} | null}: never 401, so pages can ask "who am I?". */
export const GET = route(async (req: Request) => Response.json({ user: await currentUser(req) }));
