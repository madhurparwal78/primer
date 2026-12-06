import os
import re

import pytest

from server import render
from validate import validate

PROMPT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "PROMPT.md")
EXAMPLES = re.findall(r"```python\n(.*?)```", open(PROMPT).read(), re.S)


def test_has_two_examples():
    assert len(EXAMPLES) == 2


@pytest.mark.parametrize("code", EXAMPLES)
def test_example_renders(code):
    validate(code)
    video, err = render(code, "l")
    assert err is None, err
    assert video[4:8] == b"ftyp"
