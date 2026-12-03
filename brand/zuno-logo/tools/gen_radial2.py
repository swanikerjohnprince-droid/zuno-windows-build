"""
Zuno DJ - radial refinement pass.

Round one produced the family in gen_radial.py. Two directions won:
  rad-thick   - bolder concentric rings
  rad-vinyl   - rings plus a solid centre label (a record seen head on)

This pass pushes both: weight and spacing sweeps for the thick rings, and a
set of vinyl variants that vary the centre label, the groove colours and the
details that make the mark ours rather than a generic record.

Run:  python gen_radial2.py
"""
from __future__ import annotations

import math
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from gen_radial import (  # noqa: E402
    CREAM,
    GRAD_2_STOPS,
    GRAD_STOPS,
    OUT,
    WHITE,
    arc,
    dot,
    ring,
    rings,
    svg,
    z_path,
)

C = 256.0

variants: dict[str, str] = {}


def label_dot(r, color=WHITE):
    return dot(r, color)


# --------------------------------------------------------------- thick family
# control: the round-one winner
variants["ref-t1"] = rings(widths=(18, 30, 42), color=WHITE)

# heavier still
variants["ref-t2"] = rings(widths=(24, 38, 52), color=WHITE)

# equal weights - three rings of the same boldness
variants["ref-t3"] = rings(widths=(30, 30, 30), color=WHITE)

# thick and breathing room
variants["ref-t4"] = rings(radii=(58, 108, 160), widths=(22, 34, 46), color=WHITE)

# thick and tight
variants["ref-t5"] = rings(radii=(52, 96, 140), widths=(20, 32, 44), color=WHITE)

# warm cream instead of white
variants["ref-t6"] = rings(widths=(20, 32, 44), color=CREAM)

# four rings
variants["ref-t7"] = rings(radii=(44, 88, 132, 168), widths=(14, 22, 30, 38), color=WHITE)


# --------------------------------------------------------------- vinyl family
# control: the round-one winner
variants["ref-v1"] = rings(color=WHITE) + label_dot(26, WHITE)

# bigger label
variants["ref-v2"] = rings(color=WHITE) + label_dot(36, WHITE)

# small spindle hole only
variants["ref-v3"] = rings(color=WHITE) + label_dot(11, WHITE)

# vinyl + thick rings - the two winners combined
variants["ref-v4"] = rings(widths=(18, 30, 42), color=WHITE) + label_dot(30, WHITE)

# the two winners combined, cream
variants["ref-v5"] = rings(widths=(20, 32, 44), color=CREAM) + label_dot(32, CREAM)

# gradient grooves
variants["ref-v6"] = (
    '<defs><linearGradient id="rg2" x1="0" y1="0" x2="1" y2="1">'
    f"{GRAD_2_STOPS}</linearGradient></defs>"
    + "".join(
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="none" stroke="url(#rg2)" stroke-width="{w:.2f}"/>'
        for r, w in zip((56.5, 98.9, 149.1), (18, 30, 42))
    )
    + label_dot(30, WHITE)
)

# broken outer groove - a record that is playing
variants["ref-v7"] = (
    ring(56.5, 18, WHITE)
    + ring(98.9, 30, WHITE)
    + arc(149.1, 42, 44, 316, WHITE)
    + label_dot(30, WHITE)
)

# the label carries a Z - the record is ours
variants["ref-v8"] = (
    rings(widths=(18, 30, 42), color=WHITE)
    + label_dot(44, WHITE)
    + f'<g transform="translate(-38,-38) scale(0.70) translate(38,38)">'
    f'<path d="{z_path(scale=0.72)}" stroke="#2A1AE8" stroke-width="17" fill="none" '
    f'stroke-linecap="round" stroke-linejoin="round"/></g>'
)

# the tonearm - a record with the needle on it
variants["ref-v9"] = (
    rings(widths=(18, 30, 42), color=WHITE)
    + label_dot(30, WHITE)
    + arc(196, 12, 128, 196, WHITE)
)

# a bold groove and a fine one - two rings, very confident
variants["ref-v10"] = ring(96, 20, WHITE) + ring(158, 52, WHITE) + label_dot(30, WHITE)

# the label knocked out of the gradient badge (a hole, not a disc)
variants["ref-v11"] = rings(widths=(18, 30, 42), color=WHITE) + label_dot(30, "#2A1AE8")

# orbiting dot - the needle tracking
variants["ref-v12"] = (
    rings(widths=(18, 30, 42), color=WHITE)
    + label_dot(30, WHITE)
    + dot(17, WHITE, C + 149.1 * math.cos(math.radians(-58)), C - 149.1 * math.sin(math.radians(-58)))
)

# a record with a title arc - the text on a record label
variants["ref-v13"] = (
    rings(widths=(18, 30, 42), color=WHITE)
    + arc(34, 7, 200, 340, "#2A1AE8")
)

# the label as a ring instead of a disc - a spindle ring
variants["ref-v14"] = (
    rings(widths=(18, 30, 42), color=WHITE)
    + ring(30, 13, WHITE)
    + dot(9, WHITE)
)

# split the outer groove into two arcs - a stereo pair
variants["ref-v15"] = (
    ring(56.5, 18, WHITE)
    + ring(98.9, 30, WHITE)
    + arc(149.1, 42, 10, 170, WHITE)
    + arc(149.1, 42, 190, 350, WHITE)
    + label_dot(30, WHITE)
)


for name, inner in variants.items():
    (OUT / f"{name}.svg").write_text(svg(inner), encoding="utf-8")

print(f"wrote {len(variants)} refinement variants to {OUT}")
print(", ".join(variants))
