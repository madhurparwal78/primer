import { authed } from "@/lib/http";
import { storyCoverage } from "@/lib/stories";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user) => Response.json(await storyCoverage(user.id)));
