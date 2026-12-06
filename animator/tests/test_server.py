import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

import pytest

SAMPLE = r'''from manim import *

class Explainer(Scene):
    def construct(self):
        circle = Circle(color=BLUE)
        label = MathTex(r"x^2 + y^2 = r^2").next_to(circle, DOWN)
        self.play(Create(circle), Write(label))
        self.play(Transform(circle, Square(color=YELLOW)))
        self.wait(0.5)
'''
BROKEN = "from manim import *\n\nclass Explainer(Scene):\n    def construct(self):\n        self.play(Create(NoSuchMobject()))\n"
SLOW = """from manim import *

class Explainer(Scene):
    def construct(self):
        self.add(Dot())
        for i in range(9999999):
            for j in range(9999999):
                pass
        self.wait(200)
"""
TEST_TIMEOUT = 15
PORT = 18090
DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


@pytest.fixture(scope="module")
def url():
    env = dict(os.environ, ANIMATOR_PORT=str(PORT), ANIMATOR_TIMEOUT=str(TEST_TIMEOUT))
    proc = subprocess.Popen([sys.executable, "server.py"], cwd=DIR, env=env)
    base = f"http://127.0.0.1:{PORT}"
    for _ in range(50):
        try:
            urllib.request.urlopen(base + "/health", timeout=1)
            break
        except OSError:
            time.sleep(0.1)
    yield base
    proc.terminate()
    proc.wait()


def post(url, payload):
    req = urllib.request.Request(url + "/render", data=json.dumps(payload).encode(),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return r.status, r.headers["Content-Type"], r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers["Content-Type"], e.read()


def test_health(url):
    assert urllib.request.urlopen(url + "/health").status == 200


def test_renders_mp4(url):
    t = time.time()
    status, ctype, body = post(url, {"code": SAMPLE})
    assert status == 200, body[:2000]
    assert ctype == "video/mp4"
    assert body[4:8] == b"ftyp"
    assert time.time() - t < 60
    assert not [p for p in os.listdir("/tmp") if p.startswith("render-")]


def test_validation_400(url):
    status, _, body = post(url, {"code": "import os\n"})
    assert status == 400 and "import" in json.loads(body)["error"]


def test_too_large_413(url):
    status, _, _ = post(url, {"code": "#" * 20001})
    assert status == 413


def test_bad_quality_400(url):
    assert post(url, {"code": SAMPLE, "quality": "k"})[0] == 400


def test_manim_error_422(url):
    status, _, body = post(url, {"code": BROKEN})
    data = json.loads(body)
    assert status == 422
    assert "NoSuchMobject" in data["stderr_tail"]


def test_timeout_422(url):
    t = time.time()
    status, _, body = post(url, {"code": SLOW})
    assert status == 422 and "timed out" in json.loads(body)["error"]
    assert time.time() - t < TEST_TIMEOUT + 10
