"""Static AST validation for LLM-written Manim CE code.

Defense in depth only: the container (read-only, no network, no caps, resource
limits) is the real boundary. This rejects the obvious escapes early and gives
the LLM a readable error to fix.
"""
import ast

MAX_CODE = 20_000
MAX_STR = 2_000
MAX_INT = 10**7

SCENE_BASES = {"Scene", "MovingCameraScene", "ThreeDScene"}
MODULE_IMPORTS = {"numpy": "np", "math": "math", "random": "random"}
BLOCKED_NAMES = {
    # builtins that reach code, files, frames or the interpreter
    "exec", "eval", "compile", "open", "input", "breakpoint", "globals", "locals",
    "vars", "getattr", "setattr", "delattr", "dir", "help", "exit", "quit",
    "memoryview", "__import__", "__builtins__",
    # stdlib modules (in case they leak into the namespace)
    "os", "sys", "subprocess", "socket", "shutil", "pathlib", "Path", "io",
    "importlib", "builtins", "urllib", "http", "requests", "ctypes", "pickle",
    "marshal", "tempfile", "glob", "threading", "multiprocessing", "signal",
    "inspect", "gc", "types",
    # manim helpers we don't want touched
    "logger", "console", "tempconfig", "get_ipython", "PackageNotFoundError",
    # external assets (files, images, sounds)
    "ImageMobject", "SVGMobject", "Code", "TexTemplate", "TexTemplateLibrary",
}
# Modules exported by `from manim import *`. Shadowing them as local variables
# (`for color in ...`) is fine; reaching through them (`utils.x`) is not.
MANIM_MODULES = {
    "animation", "camera", "color", "constants", "core", "data_structures",
    "manager", "manim_colors", "mobject", "opengl", "plugins", "renderer",
    "scene", "typing", "unit", "utils",
}
BLOCKED_ATTRS = {
    # file I/O on numpy / arrays
    "load", "loads", "save", "savez", "savez_compressed", "savetxt", "loadtxt",
    "genfromtxt", "fromfile", "tofile", "fromregex", "memmap", "dump", "dumps",
    "lib", "ctypeslib", "ctypes", "f2py", "distutils", "testing", "DataSource",
    # str.format attribute walking
    "format", "format_map",
    # frame / code objects
    "gi_frame", "gi_code", "cr_frame", "ag_frame", "tb_frame", "f_back",
    "f_globals", "f_locals", "f_builtins", "co_code", "func_globals",
    # manim side channels
    "add_sound", "tex_template", "system", "popen",
}
TEX_BLOCK = ("\\input", "\\include", "\\openin", "\\openout", "\\read", "\\write",
             "\\immediate", "\\catcode", "\\csname", "\\usepackage",
             "\\documentclass", "\\special", "\\directlua", "\\def", "\\let")


class ValidationError(Exception):
    pass


def _fail(node, msg):
    line = getattr(node, "lineno", None)
    raise ValidationError(f"line {line}: {msg}" if line else msg)


def _dunder(name):
    return isinstance(name, str) and name.startswith("__") and name.endswith("__")


def validate(code: str) -> None:
    if not isinstance(code, str) or not code.strip():
        raise ValidationError("code must be a non-empty string")
    if len(code) > MAX_CODE:
        raise ValidationError(f"code longer than {MAX_CODE} characters")
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        raise ValidationError(f"line {e.lineno}: syntax error: {e.msg}")

    explainers = 0
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                if a.name not in MODULE_IMPORTS or (a.asname or a.name) != MODULE_IMPORTS[a.name]:
                    _fail(node, f"import '{a.name}' not allowed (only `from manim import *`, "
                                "`import numpy as np`, `import math`, `import random`)")
        elif isinstance(node, ast.ImportFrom):
            if node.module != "manim" or node.level or [a.name for a in node.names] != ["*"]:
                _fail(node, "only `from manim import *` is allowed as a from-import")
        elif isinstance(node, ast.Name):
            if _dunder(node.id) or node.id in BLOCKED_NAMES:
                _fail(node, f"name '{node.id}' not allowed")
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("_") or node.attr in BLOCKED_ATTRS:
                _fail(node, f"attribute '.{node.attr}' not allowed")
            if isinstance(node.value, ast.Name) and node.value.id in MANIM_MODULES:
                _fail(node, f"attribute access on '{node.value.id}' not allowed")
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            if _dunder(node.name):
                _fail(node, f"defining '{node.name}' not allowed")
            if isinstance(node, ast.AsyncFunctionDef):
                _fail(node, "async code not allowed")
            if isinstance(node, ast.ClassDef) and node.name == "Explainer":
                explainers += 1
                bases = {b.id for b in node.bases if isinstance(b, ast.Name)}
                if len(node.bases) != 1 or not bases & SCENE_BASES:
                    _fail(node, "class Explainer must subclass Scene, MovingCameraScene or ThreeDScene")
        elif isinstance(node, ast.arg) and _dunder(node.arg):
            _fail(node, f"argument '{node.arg}' not allowed")
        elif isinstance(node, ast.keyword) and _dunder(node.arg):
            _fail(node, f"keyword '{node.arg}' not allowed")
        elif isinstance(node, (ast.Global, ast.Nonlocal, ast.Await, ast.AsyncFor, ast.AsyncWith)):
            _fail(node, f"{type(node).__name__} not allowed")
        elif isinstance(node, ast.Constant):
            v = node.value
            if isinstance(v, (str, bytes)):
                if len(v) > MAX_STR:
                    _fail(node, f"string literal longer than {MAX_STR} characters")
                s = v if isinstance(v, str) else v.decode("latin-1")
                if "__" in s:
                    _fail(node, "string literal containing '__' not allowed")
                bad = next((t for t in TEX_BLOCK if t in s), None)
                if bad:
                    _fail(node, f"LaTeX command '{bad}' not allowed")
            elif isinstance(v, int) and not isinstance(v, bool) and abs(v) > MAX_INT:
                _fail(node, f"integer literal larger than {MAX_INT}")
        elif isinstance(node, ast.While):
            t = node.test
            if isinstance(t, ast.Constant) and t.value and not any(
                isinstance(n, ast.Break) for b in node.body for n in ast.walk(b)
            ):
                _fail(node, "infinite loop (`while True` without break)")

    if explainers != 1:
        raise ValidationError("code must define exactly one class named Explainer(Scene)")
