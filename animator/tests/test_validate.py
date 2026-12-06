import pytest

from validate import ValidationError, validate

GOOD = '''from manim import *
import numpy as np
import math
import random


class Explainer(Scene):
    def construct(self):
        circle = Circle(color=BLUE).shift(LEFT * 2)
        label = MathTex(r"A = \\pi r^2").to_edge(UP)
        self.play(Create(circle), Write(label))
        self.play(Transform(circle, Square(color=YELLOW)), rate_func=rate_functions.smooth)
        for color in [RED, GREEN]:
            circle.set_color(color)
        x = np.linspace(0, 1, 5) * math.pi + random.random()
        n = 0
        while True:
            n += 1
            if n > 3:
                break
        self.wait(0.5)
'''

GOOD_CAMERA = '''from manim import *

class Explainer(MovingCameraScene):
    def construct(self):
        dot = Dot()
        self.play(self.camera.frame.animate.scale(0.5).move_to(dot))
        self.play(FadeIn(Text(f"{3:.1f} units", font_size=36)))
'''


def scene(body):
    return f"from manim import *\n\nclass Explainer(Scene):\n    def construct(self):\n        {body}\n"


@pytest.mark.parametrize("code", [GOOD, GOOD_CAMERA])
def test_accepts_good(code):
    validate(code)


ATTACKS = {
    "import os": "import os\n" + scene("self.wait()"),
    "import subprocess": "import subprocess\n" + scene("subprocess.run(['id'])"),
    "from os": "from os import system\n" + scene("self.wait()"),
    "urllib": "import urllib.request\n" + scene("urllib.request.urlopen('http://x')"),
    "numpy alias": "import numpy\n" + scene("self.wait()"),
    "__import__": scene("__import__('os').system('id')"),
    "open": scene("open('/etc/passwd').read()"),
    "getattr subclasses": scene("getattr(Scene, '__subclasses__')()"),
    "dunder attr": scene("Scene.__subclasses__()"),
    "np.load": scene("np.load('/etc/passwd')"),
    "np.lib": scene("np.lib.format"),
    "while true": scene("while True: pass"),
    "eval": scene("eval('1')"),
    "exec": scene("exec('x=1')"),
    "globals": scene("globals()"),
    "format escape": scene("'{0.x}'.format(self)"),
    "dunder string": scene("x = '__class__'"),
    "tex input": scene(r"MathTex(r'\input{/etc/passwd}')"),
    "image": scene("ImageMobject('x.png')"),
    "sound": scene("self.add_sound('x.wav')"),
    "manim utils": scene("utils.file_ops"),
    "long literal": scene("x = '" + "a" * 3000 + "'"),
    "huge int": scene("x = 10000000000"),
    "no explainer": "from manim import *\nclass Foo(Scene):\n    def construct(self): pass\n",
    "two explainers": scene("pass") + "\nclass Explainer(Scene):\n    pass\n",
    "wrong base": "from manim import *\nclass Explainer(object):\n    pass\n",
    "syntax": "class Explainer(Scene:\n",
    "too long": scene("pass") + "#" * 20001,
}


@pytest.mark.parametrize("name", ATTACKS)
def test_rejects_attack(name):
    with pytest.raises(ValidationError):
        validate(ATTACKS[name])
