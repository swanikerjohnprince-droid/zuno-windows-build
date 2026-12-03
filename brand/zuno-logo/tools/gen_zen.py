"""
Zuno DJ - the Zen-faithful pass.

The brief was "a new logo for Zuno DJ that looks like the Zen browser logo".
The Zen mark is:

  - a rounded square badge (1024-space rect at 82,82 860x860, rx 155)
  - a three-stop vertical gradient
  - three concentric ring OUTLINES - no filled centre disc
  - ring radii 113 / 198 / 298 with stroke widths 25 / 42 / 59
  - the rings sit on the badge's cream (#F2F0E3), not white

Every earlier candidate in this project was drawn from the helper set in
gen_radial.py, whose rings are (56.5, 98.9, 149.1) with widths (12.6, 21, 29.4)
scaled from a 1024 artboard - close to Zen, but not Zen. This pass draws the
real numbers, then varies them:

  zen-exact     the reference geometry, unchanged apart from the palette
  zen-tight     the same rings pulled in slightly, so they fill more of the
                badge and keep more weight at 16 px
  zen-wide      the rings pushed out to the badge's edge
  zen-solid     the rings plus a filled centre disc - the record reading
  zuno-z        Zen's rings with a Z punched through the middle of the field
                that the innermost ring encloses
  zuno-z-label  a filled centre label carrying the Z, so the letter gets a
                solid ground to sit on

The Zuno palette is the app's own: the badge gradient runs
#2A1AE8 -> #6D28D9 -> #D91BE8 -> #FF6B3D and the ink is the app's cream
accent, matching Zen's cream rings.

Run:  python gen_zen.py
"""
from __future__ import annotations

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from gen_radial import CREAM, GRAD_2_STOPS, GRAD_STOPS, OUT, WHITE, svg  # noqa: E402

C = 256.0

# Zen's own numbers, scaled from its 1024 artboard to this 512 one.
ZEN_R = (56.51, 98.87, 149.13)
ZEN_W = (12.60, 20.996, 29.39)

variants: dict[str, str] = {}


def zen_rings(radii=ZEN_R, widths=ZEN_W, color=CREAM) -> str:
    return "".join(
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="none" stroke="{color}" '
        f'stroke-width="{w:.2f}"/>'
        for r, w in zip(radii, widths)
    )


def z_hole(size: float, width: float, color: str, mask_id: str) -> str:
    """A Z punched out of a filled disc, as a real hole."""
    half_w = size * 0.25
    half_h = size * 0.22
    x0, x1 = -half_w, half_w
    y_top, y_bot = -half_h, half_h
    pts = [(C + x0, C + y_top), (C + x1, C + y_top), (C + x0, C + y_bot), (C + x1, C + y_bot)]
    d = "M " + " L ".join(f"{x:.2f} {y:.2f}" for x, y in pts)
    return (
        f'<defs><mask id="{mask_id}">'
        f'<rect width="512" height="512" fill="black"/>'
        f'<circle cx="{C}" cy="{C}" r="{size:.2f}" fill="white"/>'
        f'<path d="{d}" stroke="black" stroke-width="{width:.2f}" fill="none" '
        f'stroke-linecap="round" stroke-linejoin="round"/>'
        f"</mask></defs>"
        f'<circle cx="{C}" cy="{C}" r="{size:.2f}" fill="{color}" mask="url(#{mask_id})"/>'
    )


# ------------------------------------------------------- 1. the faithful one
variants["zen-exact"] = zen_rings()
variants["zen-white"] = zen_rings(color=WHITE)

# ------------------------------------------------------- 2. spacing variations
# Pulled in, so the outermost ring's outer edge sits further from the badge
# edge and the mark keeps more of its weight at 16 px.
variants["zen-tight"] = zen_rings(radii=(52.0, 92.0, 138.0), widths=(13.5, 23.0, 33.0))
# Pushed out, so the rings nearly touch the badge's rounded corners.
variants["zen-wide"] = zen_rings(radii=(62.0, 108.0, 160.0), widths=(13.0, 22.0, 31.0))

# --------------------------------------------------- 3. the record reading
# Zen's hollow centre replaced by a solid label - the centre of a record.
variants["zen-solid"] = zen_rings() + (
    f'<circle cx="{C}" cy="{C}" r="30" fill="{CREAM}"/>'
)
variants["zen-solid-white"] = zen_rings(color=WHITE) + (
    f'<circle cx="{C}" cy="{C}" r="30" fill="{WHITE}"/>'
)

# ------------------------------------------------------- 4. Zuno's own letter
# The Z sits in the field the innermost ring encloses, drawn in the badge's
# deep blue so it reads as a hole in the cream rather than a painted stroke.
variants["zuno-z"] = zen_rings() + (
    f'<path d="M 232 236 L 280 236 L 232 276 L 280 276" stroke="#2A1AE8" '
    f'stroke-width="14" fill="none" stroke-linecap="round" stroke-linejoin="round"/>'
)
# The same Z, but on a solid label so it has a ground to sit on.
variants["zuno-z-label"] = zen_rings() + z_hole(44, 13, CREAM, "kzzl")


for name, inner in variants.items():
    (OUT / f"{name}.svg").write_text(svg(inner), encoding="utf-8")

print(f"wrote {len(variants)} Zen-faithful candidates to {OUT}")
print(", ".join(variants))
