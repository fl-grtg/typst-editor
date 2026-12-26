"""web/build.py writes CSS lengths as rem, so the root font size scales the interface."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "web"))

import build  # noqa: E402


def test_css_lengths_become_exact_rem():
    css = "a { margin: 0 -8px 13.5px; padding: calc(100% - 16px); width: 0px; border: .5px solid; --h: 24px }"
    assert build.scalable_css(css) == (
        "a { margin: 0 -.5rem .84375rem; padding: calc(100% - 1rem); width: 0rem; border: .03125rem solid; --h: 1.5rem }")


def test_what_does_not_scale_stays():
    for css in ("html { font-size: 16PX; }", "@media (max-width: 720px) {", 'a { background: url("data:image/svg+xml,<svg width=\'6px\'/>") }',
                "#a1px .b2px { top: 5% }"):
        assert build.scalable_css(css) == css
    assert build.scalable_css("@container (width < 510px) { a { top: 1px } }") == "@container (width < 31.875rem) { a { top: .0625rem } }"


def test_icons_scale_but_not_the_drawing_inside():
    svg = '<svg width="14" height="14" viewBox="0 0 16 16" stroke-width="1.5"><rect width="6" height="3"/></svg>'
    assert build.scalable_icons(svg) == svg.replace('width="14" height="14"', 'width=".875rem" height=".875rem"')
