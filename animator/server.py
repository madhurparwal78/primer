"""Manim render sidecar: POST /render {code, quality} -> video/mp4. Stdlib only."""
import glob
import json
import os
import resource
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from validate import MAX_CODE, ValidationError, validate

PORT = int(os.environ.get("ANIMATOR_PORT", "8090"))
TIMEOUT = float(os.environ.get("ANIMATOR_TIMEOUT", "90"))
MAX_OUT = 20 * 1024 * 1024
MAX_BODY = MAX_CODE * 4 + 1024
QUEUE_WAIT = TIMEOUT + 30
TAIL = 3000

render_lock = threading.Lock()  # ponytail: one render at a time; queue = threads blocked on this lock


def _limits():
    os.setsid()
    resource.setrlimit(resource.RLIMIT_FSIZE, (64 * 1024 * 1024,) * 2)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))


def render(code, quality):
    """Returns (mp4 bytes, None) or (None, (status, payload))."""
    work = tempfile.mkdtemp(prefix="render-", dir="/tmp")
    try:
        with open(os.path.join(work, "scene.py"), "w") as f:
            f.write(code)
        env = {
            "PATH": os.environ["PATH"], "HOME": work, "LANG": "C.UTF-8",
            "TERM": "dumb", "NO_COLOR": "1", "COLUMNS": "120",
            "PYTHONDONTWRITEBYTECODE": "1",
            # kpathsea: LaTeX may not read/write absolute paths or run shell commands
            "openin_any": "p", "openout_any": "p", "shell_escape": "f",
        }
        cmd = [sys.executable, "-m", "manim", "render", f"-q{quality}",
               "--disable_caching", "--progress_bar", "none", "-v", "WARNING",
               "--media_dir", os.path.join(work, "media"), "-o", "out",
               "scene.py", "Explainer"]
        proc = subprocess.Popen(cmd, cwd=work, env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                preexec_fn=_limits)
        try:
            out, _ = proc.communicate(timeout=TIMEOUT)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            out, _ = proc.communicate()
            return None, (422, {"error": f"render timed out after {TIMEOUT:g}s",
                                "stderr_tail": _tail(out, work)})
        if proc.returncode != 0:
            return None, (422, {"error": f"manim exited with code {proc.returncode}",
                                "stderr_tail": _tail(out, work)})
        files = glob.glob(os.path.join(work, "media", "videos", "**", "out.mp4"), recursive=True)
        if not files:
            return None, (422, {"error": "manim produced no video (did the scene animate anything?)",
                                "stderr_tail": _tail(out, work)})
        if os.path.getsize(files[0]) > MAX_OUT:
            return None, (422, {"error": "video larger than 20 MB; make it shorter or use quality 'l'",
                                "stderr_tail": ""})
        with open(files[0], "rb") as f:
            return f.read(), None
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _tail(out, work):
    return out.decode("utf-8", "replace").replace(work + "/", "")[-TAIL:]


class Handler(BaseHTTPRequestHandler):
    def _json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            return self._json(200, {"ok": True})
        self._json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/render":
            return self._json(404, {"error": "not found"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return self._json(400, {"error": "bad Content-Length"})
        if length > MAX_BODY:
            return self._json(413, {"error": "request too large"})
        try:
            req = json.loads(self.rfile.read(length) or b"null")
        except ValueError:
            return self._json(400, {"error": "body must be JSON"})
        if not isinstance(req, dict) or not isinstance(req.get("code"), str):
            return self._json(400, {"error": "body must be {code: string, quality?: 'l'|'m'}"})
        code, quality = req["code"], req.get("quality", "l")
        if len(code) > MAX_CODE:
            return self._json(413, {"error": f"code longer than {MAX_CODE} characters"})
        if quality not in ("l", "m"):
            return self._json(400, {"error": "quality must be 'l' or 'm'"})
        try:
            validate(code)
        except ValidationError as e:
            return self._json(400, {"error": f"validation failed: {e}"})
        if not render_lock.acquire(timeout=QUEUE_WAIT):
            return self._json(503, {"error": "renderer busy, retry later"})
        try:
            video, err = render(code, quality)
        finally:
            render_lock.release()
        if err:
            return self._json(*err)
        self.send_response(200)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Content-Length", str(len(video)))
        self.end_headers()
        self.wfile.write(video)

    def log_message(self, fmt, *args):
        sys.stderr.write("animator: " + (fmt % args) + "\n")


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
