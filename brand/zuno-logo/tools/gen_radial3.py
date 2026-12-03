"""
Zuno DJ - radial finals.

Round two (gen_radial2.py) narrowed the field to two things the eye kept
returning to: BOLD concentric rings, and a record's centre label. This pass
fixes the three broken variants from round two and pushes the winning
direction through a final proportion/weight sweep.

Broken in round two, fixed here:
  ref-v7  the gap was drawn as a huge open arc that read as a separate shape
          rather than a broken groove - now a small, deliberate gap
  ref-v8  the Z in the label was mis-transformed and rendered as a blob
          - now a properly scaled Z knocked out of the label
  ref-v9  the tonearm read as a stray line - now a proper arm with a head

Run:  python gen_radial3.py
"""
from __future__ import annotations

import math
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from gen_radial import CREAM, GRAD_2_STOPS, OUT, WHITE, arc, dot, ring, rings, svg  # noqa: E402

C = 256.0

variants: dict[str, str] = {}


def label(r, color=WHITE):
    return dot(r, color)


# ------------------------------------------------------------ bold ring sweep
variants["fin-r1"] = rings(widths=(22, 36, 50), color=WHITE)
variants["fin-r2"] = rings(widths=(24, 38, 52), color=WHITE)
variants["fin-r3"] = rings(radii=(58, 108, 160), widths=(22, 34, 46), color=WHITE)
variants["fin-r4"] = rings(radii=(54, 100, 148), widths=(24, 38, 52), color=WHITE)
variants["fin-r5"] = rings(widths=(22, 36, 50), color=CREAM)


# ------------------------------------------------- bold rings + record label
variants["fin-v1"] = rings(widths=(22, 36, 50), color=WHITE) + label(34, WHITE)
variants["fin-v2"] = rings(widths=(22, 36, 50), color=WHITE) + label(26, WHITE)
variants["fin-v3"] = rings(widths=(18, 30, 42), color=WHITE) + label(30, WHITE)
variants["fin-v4"] = rings(radii=(58, 108, 160), widths=(22, 34, 46), color=WHITE) + label(34, WHITE)
variants["fin-v5"] = rings(widths=(22, 36, 50), color=CREAM) + label(34, CREAM)


# ------------------------------------------------------- the fixed three
# a small, deliberate break in the outer groove
variants["fin-gap"] = (
    ring(56.5, 20, WHITE)
    + ring(98.9, 33, WHITE)
    + arc(149.1, 48, 24, 336, WHITE)
    + label(30, WHITE)
)

# a Z knocked out of the centre label
_z = (
    "M 222 236 L 290 230 L 224 282 L 292 276"
)
variants["fin-z"] = (
    rings(widths=(22, 36, 50), color=WHITE)
    + label(46, WHITE)
    + f'<path d="{_z}" stroke="#2A1AE8" stroke-width="11" fill="none" '
    f'stroke-linecap="round" stroke-linejoin="round"/>'
)

# a tonearm with a head, anchored off the top-right of the badge
variants["fin-arm"] = (
    rings(widths=(22, 36, 50), color=WHITE)
    + label(30, WHITE)
    + arc(196, 11, 118, 152, WHITE)
    + dot(15, WHITE, C + 196 * math.cos(math.radians(152)), C - 196 * math.sin(math.radians(152)))
)

# gradient grooves with a white label
variants["fin-grad"] = (
    '<defs><linearGradient id="fg" x1="0" y1="0" x2="1" y2="1">'
    f"{GRAD_2_STOPS}</linearGradient></defs>"
    + "".join(
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="none" stroke="url(#fg)" stroke-width="{w:.2f}"/>'
        for r, w in zip((56.5, 98.9, 149.1), (22, 36, 50))
    )
    + label(34, WHITE)
)

# a spindle ring instead of a solid label, with the hole
variants["fin-spindle"] = (
    rings(widths=(22, 36, 50), color=WHITE)
    + ring(34, 14, WHITE)
    + dot(10, WHITE)
)

# the outer groove breaks into two - a stereo pair
variants["fin-split"] = (
    ring(56.5, 20, WHITE)
    + ring(98.9, 33, WHITE)
    + arc(149.1, 48, 12, 168, WHITE)
    + arc(149.1, 48, 192, 348, WHITE)
    + label(30, WHITE)
)

# a needle dot riding the outer groove
variants["fin-orbit"] = (
    rings(widths=(22, 36, 50), color=WHITE)
    + label(30, WHITE)
    + dot(19, WHITE, C + 149.1 * math.cos(math.radians(-62)), C - 149.1 * math.sin(math.radians(-62)))
)


for name, inner in variants.items():
    (OUT / f"{name}.svg").write_text(svg(inner), encoding="utf-8")

print(f"wrote {len(variants)} final candidates to {OUT}")
print(", ".join(variants))
