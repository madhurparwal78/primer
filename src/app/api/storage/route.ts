import { authed } from "@/lib/http";
import { storageStats } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user) => Response.json(await storageStats(user)));
