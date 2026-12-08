import { authed } from "@/lib/http";
import { sourceList } from "@/lib/jobsearch/sources";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user) => Response.json({ sources: sourceList(user.role === "owner") }));
