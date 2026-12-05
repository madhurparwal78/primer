import { createHash } from "node:crypto";

const DROP = /^(utm_.*|ref|fbclid|gclid)$/i;

export function canonicalUrl(u: string): string {
  const url = new URL(u.trim());
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const p = url.pathname;

  if (host === "arxiv.org" || host === "export.arxiv.org") {
    const m = p.match(/^\/(?:abs|pdf)\/(.+?)(?:v\d+)?(?:\.pdf)?\/?$/);
    if (m) return `https://arxiv.org/abs/${m[1]}`;
  }
  const yt =
    host === "youtu.be" ? p.slice(1).split("/")[0]
    : host === "youtube.com" || host === "m.youtube.com" ? (p.match(/^\/(?:shorts|embed)\/([^/]+)/)?.[1] ?? (p === "/watch" ? url.searchParams.get("v") : null))
    : null;
  if (yt) return `https://youtube.com/watch?v=${yt}`;

  const params = [...url.searchParams].filter(([k]) => !DROP.test(k)).sort(([a, x], [b, y]) => a.localeCompare(b) || x.localeCompare(y));
  const qs = new URLSearchParams(params).toString();
  const path = p.length > 1 ? p.replace(/\/+$/, "") : "";
  return `https://${host}${url.port ? `:${url.port}` : ""}${path || "/"}${qs ? `?${qs}` : ""}`;
}

export const queryHash = (connector: string, q: string) =>
  createHash("sha256").update(`${connector}\n${q.trim().toLowerCase()}`).digest("hex");
