"""
Zuno DJ - the last round. Six finalists, narrowed to the real decisions.

The corrected set fixed the ring separation and got the Z to appear. What
the review still flagged:

  * the Z crowded the innermost ring, so the letter and the ring formed one
    merged junction - the letter needs clear breathing room
  * the indigo Z was the only off-palette thing on the mark and read as a
    sticker rather than part of the design
  * a plain bullseye carries no "Zuno" at all

So this round only varies the things that matter:

  n1  cream Z, large        the letter in the same ink as the rings
  n2  cream Z, small        the same, with more air around it
  n3  indigo Z              the cool letter, for comparison
  n4  Z knocked out of a record label
  n5  no letter at all      the record read, plain - the safe option
  n6  cream Z on the old blue ramp, to settle the palette

Run:  python gen_micro.py
"""
from __future__ import annotations

import pathlib

OUT = pathlib.Path(__file__).resolve().parent.parent / "concepts"
OUT.mkdir(parents=True, exist_ok=True)

C = 256.0

CREAM = "#F2F0E3"
INDIGO = "#2A1AE8"

RAMP_ZUNO = [
    ("#FF8A4C", 0.0),
    ("#F2557A", 0.42),
    ("#D91BE8", 0.74),
    ("#2A1AE8", 1.0),
]
RAMP_BLUE = [
    ("#2A1AE8", 0.0),
    ("#6D28D9", 0.38),
    ("#D91BE8", 0.72),
    ("#FF6B3D", 1.0),
]


def stops(ramp) -> str:
    return "".join(f'<stop offset="{o}" stop-color="{c}"/>' for c, o in ramp)


ZEN_R = (56.51, 98.87, 149.13)
ZEN_W = (12.60, 20.996, 29.39)


def rings(radii, widths, color=CREAM) -> str:
    return "".join(
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="none" stroke="{color}" '
        f'stroke-width="{w:.2f}"/>'
        for r, w in zip(radii, widths)
    )


def z_path(cx: float, cy: float, width: float, height: float, color: str, stroke: float) -> str:
    """A Z drawn as a stroke. Square caps and joins so the counters stay open
    when the mark is scaled down."""
    hw = width / 2
    hh = height / 2
    pts = [
        (cx - hw, cy - hh),
        (cx + hw, cy - hh),
        (cx - hw, cy + hh),
        (cx + hw, cy + hh),
    ]
    d = "M " + " L ".join(f"{x:.2f} {y:.2f}" for x, y in pts)
    return (
        f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{stroke:.2f}" '
        f'stroke-linecap="butt" stroke-linejoin="miter"/>'
    )


def label_with_z(r: float, width: float, height: float) -> str:
    """A cream record label with the Z knocked out of it."""
    z = z_path(C, C, width, height, "black", 12.0)
    return (
        f'<defs><mask id="kzz">'
        f'<rect width="512" height="512" fill="black"/>'
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="white"/>'
        f"{z}"
        f"</mask></defs>"
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="{CREAM}" mask="url(#kzz)"/>'
    )


def disc(r: float, color: str = CREAM) -> str:
    return f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="{color}"/>'


def svg(inner: str, ramp, rx: float = 118.0) -> str:
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" '
        'viewBox="0 0 512 512">'
        f'<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">'
        f"{stops(ramp)}</linearGradient></defs>"
        f'<rect width="512" height="512" rx="{rx:.0f}" fill="url(#bg)"/>'
        f"{inner}</svg>"
    )


variants: dict[str, str] = {}

variants["n1-z-cream-large"] = svg(
    rings(ZEN_R, ZEN_W) + z_path(C, C, 54.0, 40.0, CREAM, 12.0), RAMP_ZUNO
)
variants["n2-z-cream-small"] = svg(
    rings(ZEN_R, ZEN_W) + z_path(C, C, 46.0, 34.0, CREAM, 12.0), RAMP_ZUNO
)
variants["n3-z-indigo"] = svg(
    rings(ZEN_R, ZEN_W) + z_path(C, C, 54.0, 40.0, INDIGO, 12.0), RAMP_ZUNO
)
variants["n4-label-z"] = svg(
    rings(ZEN_R, ZEN_W) + label_with_z(44.0, 46.0, 34.0), RAMP_ZUNO
)
variants["n5-vinyl"] = svg(rings(ZEN_R, ZEN_W) + disc(24.0), RAMP_ZUNO)
variants["n6-z-cream-blue"] = svg(
    rings(ZEN_R, ZEN_W) + z_path(C, C, 54.0, 40.0, CREAM, 12.0), RAMP_BLUE
)

for name, markup in variants.items():
    (OUT / f"{name}.svg").write_text(markup, encoding="utf-8")

print(f"wrote {len(variants)} finalists to {OUT}")
print(", ".join(variants))
