"""Tiny JobSpy sidecar for Primer (opt-in, owner-only). POST /search -> normalized JSON.

Low volume by design: one search at a time, at most one per minute, at most 30 results per site. LinkedIn, Indeed and
Glassdoor forbid scraping in their terms and can block the IP this runs from. It only reads search results; it never
applies to anything.
"""
import json
import math
import threading
import time
from datetime import date, datetime
from http.server import BaseHTTPRequestHandler, HTTPServer

from jobspy import scrape_jobs

SITES = {"linkedin", "indeed", "glassdoor"}
MIN_GAP_SEC = 60
lock = threading.Lock()
last_run = [0.0]


def clean(v):
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return None
    if isinstance(v, (date, datetime)):
        return v.isoformat()
    return v


def salary(r):
    lo, hi = clean(r.get("min_amount")), clean(r.get("max_amount"))
    if not lo:
        return None
    cur, per = clean(r.get("currency")) or "", clean(r.get("interval")) or ""
    return f"{cur} {int(lo):,}{f'-{int(hi):,}' if hi else ''} {per}".strip()


def normalize(r):
    return {
        "id": str(clean(r.get("id")) or clean(r.get("job_url")) or ""),
        "site": clean(r.get("site")),
        "url": clean(r.get("job_url")),
        "title": clean(r.get("title")),
        "company": clean(r.get("company")),
        "location": clean(r.get("location")),
        "is_remote": clean(r.get("is_remote")),
        "salary": salary(r),
        "description": (clean(r.get("description")) or "")[:8000],
        "date_posted": clean(r.get("date_posted")),
    }


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.reply(200, {"ok": True}) if self.path == "/health" else self.reply(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/search":
            return self.reply(404, {"error": "not found"})
        try:
            body = json.loads(self.rfile.read(min(int(self.headers.get("content-length") or 0), 10_000)) or b"{}")
            sites = [s for s in body.get("sites") or [] if s in SITES] or ["linkedin"]
            query = str(body.get("query") or "").strip()[:120]
            location = (str(body.get("location") or "").strip()[:120]) or None
            results = max(1, min(int(body.get("results") or 10), 30))
            hours_old = max(1, min(int(body.get("hours_old") or 72), 720))
        except (ValueError, TypeError):
            return self.reply(400, {"error": "bad request"})
        if not query:
            return self.reply(400, {"error": "query required"})
        if not lock.acquire(blocking=False):
            return self.reply(429, {"error": "busy"})
        try:
            wait = MIN_GAP_SEC - (time.time() - last_run[0])
            if wait > 0:
                return self.reply(429, {"error": "rate_limited", "retry_after": math.ceil(wait)})
            last_run[0] = time.time()
            df = scrape_jobs(site_name=sites, search_term=query, location=location, results_wanted=results,
                             hours_old=hours_old, country_indeed=str(body.get("country_indeed") or "USA"))
            jobs = [normalize(r) for r in df.to_dict("records")]
            self.reply(200, {"jobs": [j for j in jobs if j["url"] and j["title"]]})
        except Exception as e:  # a blocked site shouldn't crash the server
            self.reply(502, {"error": str(e)[:300]})
        finally:
            lock.release()

    def log_message(self, fmt, *args):
        print("[jobspy]", fmt % args, flush=True)


if __name__ == "__main__":
    HTTPServer(("0.0.0.0", 8000), Handler).serve_forever()
