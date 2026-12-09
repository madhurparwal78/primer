import { q } from "@/lib/db";
import { authed, ownerOnly } from "@/lib/http";
import type { HiddenItem, ReportedItem } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Owner only. Open reports grouped by item (oldest first), and the cards hidden everywhere (newest first). */
export const GET = authed(async (user) => {
  if (user.role !== "owner") return ownerOnly();
  const [open, hidden] = await Promise.all([
    q<ReportedItem>(
      `SELECT r.item_id AS "itemId", ci.title, ci.canonical_url AS url, count(*)::int AS reports,
              (SELECT jsonb_object_agg(reason, n) FROM (SELECT reason, count(*)::int AS n FROM item_reports
                 WHERE item_id = r.item_id AND resolved_at IS NULL GROUP BY reason) x) AS reasons,
              coalesce(array_agg(r.note ORDER BY r.created_at) FILTER (WHERE r.note IS NOT NULL AND r.note <> ''), '{}') AS notes,
              coalesce(jsonb_agg(DISTINCT jsonb_build_object('id', g.id, 'title', g.title)) FILTER (WHERE g.id IS NOT NULL), '[]') AS goals,
              min(r.created_at) AS "firstReportedAt"
         FROM item_reports r JOIN content_items ci ON ci.id = r.item_id LEFT JOIN goals g ON g.id = r.goal_id
        WHERE r.resolved_at IS NULL
        GROUP BY r.item_id, ci.title, ci.canonical_url
        ORDER BY min(r.created_at)`,
    ),
    q<HiddenItem>(
      `SELECT id AS "itemId", title, canonical_url AS url, hidden_at AS "hiddenAt" FROM content_items
        WHERE hidden_at IS NOT NULL ORDER BY hidden_at DESC`,
    ),
  ]);
  return Response.json({ open, hidden });
});
