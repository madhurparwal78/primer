import { route } from "@/lib/http";
import { storageStats } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async () => Response.json(await storageStats()));
