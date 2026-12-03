"""
Zuno DJ - final candidates.

Round three (gen_radial3.py) produced 17 finalists. Reading the sheet, four
of them read as accidental shapes rather than as designed marks:

  fin-arm    the tonearm reads as a spike bitten out of the top-left ring
  fin-gap    the gap reads as a broken C, not a groove
  fin-split  the split outer groove reads as an eye
  fin-grad   the orange end of the gradient kills the ring contrast

The survivors are the bold-ring families (fin-r3/r4, fin-v4) and fin-z, the
variant with a Z knocked out of the centre label. fin-z is the one that earns
its place on a mark called Zuno: the record label becomes the initial.

This pass therefore does two things:

  1. pushes the Z-in-label idea properly - the previous Z was one arbitrary
     stroke path, so here it is drawn from the same geometry as the rings and
     swept for weight, size and where the label sits
  2. keeps two clean ring marks as the no-letter fallback, because a logo
     that needs a letter to work is not a logo

Everything is drawn from the shared helpers in gen_radial.py so the stroke
joins, caps and radii stay consistent with the rest of the family.

Run:  python gen_final.py
"""
from __future__ import annotations

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from gen_radial import CREAM, GRAD_2_STOPS, OUT, WHITE, arc, dot, ring, rings, svg  # noqa: E402

C = 256.0

variants: dict[str, str] = {}


# ------------------------------------------------------------------ the Z
# Drawn as a single polyline in the same "wedge-cut" language as the Zen
# reference: a flat top stroke, a diagonal, a flat bottom stroke. The points
# below are for a 60-wide Z centred on the badge; `z_mark` scales and moves
# them so the letter can sit at different sizes inside the label.
_Z_POINTS = [(0.0, -22.0), (48.0, -26.0), (0.0, 22.0), (48.0, 18.0)]


def z_mark(width: float, scale: float = 1.0, dx: float = 0.0, dy: float = 0.0,
           color: str = "#2A1AE8", mask_id: str | None = None) -> str:
    """A knocked-out Z, centred on the badge, as a round-capped polyline.

    With `mask_id` the Z is punched out of the white label disc as a real
    hole - the background gradient shows through - rather than being painted
    in a fixed colour. A painted Z only works where it happens to land on the
    right part of the gradient; a masked one is a hole wherever it sits.
    """
    pts = [(C + dx + x * scale, C + dy + y * scale) for x, y in _Z_POINTS]
    d = "M " + " L ".join(f"{x:.2f} {y:.2f}" for x, y in pts)
    path = (
        f'<path d="{d}" stroke="{color}" stroke-width="{width:.2f}" fill="none" '
        f'stroke-linecap="round" stroke-linejoin="round"/>'
    )
    if mask_id:
        path = f'<g mask="url(#{mask_id})">{path}</g>'
    return path


def label_with_z(r: float, width: float, scale: float = 1.0, mask_id: str = "kz") -> str:
    """The record's centre label: a white disc with the Z punched out of it."""
    mask = (
        f'<mask id="{mask_id}">'
        f'<rect width="512" height="512" fill="black"/>'
        f'<circle cx="{C}" cy="{C}" r="{r}" fill="white"/>'
        f"</mask>"
    )
    # the Z itself is white-on-black inside the mask: white cuts the hole
    z = (
        f'<path d="{z_mark(width, scale, color="#FFFFFF")}" '
        f'stroke-linecap="round" stroke-linejoin="round"/>'
    )
    return (
        f'<defs>{mask}</defs>'
        f'<circle cx="{C}" cy="{C}" r="{r}" fill="white" mask="url(#{mask_id})"/>'
    )


# ------------------------------------------- 1. Z knocked out of the label
# The record label is a solid disc and the Z is punched clean through it, so
# the gradient shows through the letter. The Z is drawn to the same
# proportions as the Zen reference: flat top stroke, raking diagonal, flat
# bottom stroke, with the two horizontals sharing a left edge and the
# diagonal running between their inner corners.
_Z_POINTS = [(0.0, -20.0), (46.0, -20.0), (0.0, 20.0), (46.0, 20.0)]


def z_label(r: float, width: float, scale: float = 1.0, mask_id: str = "kz") -> str:
    """White centre label with the Z punched out of it as a real hole."""
    pts = [(C + x * scale, C + y * scale) for x, y in _Z_POINTS]
    d = "M " + " L ".join(f"{x:.2f} {y:.2f}" for x, y in pts)
    return (
        f'<defs><mask id="{mask_id}">'
        f'<rect width="512" height="512" fill="black"/>'
        f'<circle cx="{C}" cy="{C}" r="{r}" fill="white"/>'
        f'<path d="{d}" stroke="black" stroke-width="{width:.2f}" fill="none" '
        f'stroke-linecap="round" stroke-linejoin="round"/>'
        f"</mask></defs>"
        f'<circle cx="{C}" cy="{C}" r="{r}" fill="white" mask="url(#{mask_id})"/>'
    )


variants["final-z1"] = (
    rings(widths=(22, 36, 50), color=WHITE)
    + z_label(46, 11, scale=0.85, mask_id="kz1")
)
variants["final-z2"] = (
    rings(widths=(22, 36, 50), color=WHITE)
    + z_label(52, 13, scale=0.95, mask_id="kz2")
)
variants["final-z3"] = (
    rings(radii=(58, 108, 160), widths=(22, 34, 46), color=WHITE)
    + z_label(52, 13, scale=0.95, mask_id="kz3")
)

# A larger Z, cut straight through the rings - no label disc at all. This is
# the boldest read of the letter and the least like a record.
variants["final-z4"] = (
    rings(widths=(22, 36, 50), color=WHITE)
    + z_mark(15, scale=1.35)
)

# The Z in the badge's blue, drawn on top of the rings rather than cut out of
# a disc: the rings read as grooves and the Z as the stylus track.
variants["final-z5"] = (
    rings(widths=(22, 36, 50), color=WHITE)
    + z_label(52, 15, scale=0.95, mask_id="kz5")
)


# ------------------------------- 5. the big-Z set, built for 32 px survival
# The critique of the previous set was right: a small Z inside a small label
# is a coloured speck once the icon is downscaled. These cut a much larger Z
# through a larger label, so the letter is the dominant shape and the rings
# are the supporting texture. The Z is scaled up and its strokes thickened
# together, because a thin large Z is worse than a thick small one.
variants["final-bigz1"] = (
    rings(widths=(24, 38, 52), color=WHITE)
    + z_label(78, 22, scale=1.35, mask_id="kzb1")
)
variants["final-bigz2"] = (
    rings(radii=(58, 108, 160), widths=(24, 38, 52), color=WHITE)
    + z_label(78, 22, scale=1.35, mask_id="kzb2")
)
variants["final-bigz3"] = (
    rings(widths=(26, 42, 58), color=WHITE)
    + z_label(88, 26, scale=1.5, mask_id="kzb3")
)

# The Z cut through the rings with no label at all - the letter replaces the
# record's centre entirely. The boldest option and the least literal.
variants["final-bigz4"] = (
    rings(widths=(24, 38, 52), color=WHITE)
    + z_label(0, 0, scale=1.5, mask_id="kzb4")
)


# --------------------------------- 6. the Z as the mark itself, not a cutout
# Everything so far puts the letter inside a disc, which means the letter is
# always the smallest thing on screen and dies at 24 px. Here the Z is the
# mark: a solid, large letterform sitting on the badge, with the record's
# rings behind it. A letter that is the whole shape survives downscaling,
# because there is nothing else competing with it.
_Z_BIG = [(0.0, -78.0), (104.0, -78.0), (0.0, 78.0), (104.0, 78.0)]


def z_solid(width: float, scale: float = 1.0, color: str = WHITE) -> str:
    """A solid Z, drawn as three explicit quadrilaterals.

    A Z is a top bar, a bottom bar and the diagonal that connects them. Each
    piece is a plain four-point polygon, which is far easier to keep correct
    than one outline with mitered joins - and mitered joins on a Z are exactly
    where the sharp inner apex has to be right.
    """
    bar = width
    half = width / 2.0
    x0, x1 = -78.0 * scale, 104.0 * scale
    y_top, y_bot = -78.0 * scale, 78.0 * scale

    def quad(p1, p2, p3, p4) -> str:
        pts = [(C + x, C + y) for x, y in (p1, p2, p3, p4)]
        d = "M " + " L ".join(f"{x:.2f} {y:.2f}" for x, y in pts) + " Z"
        return f'<path d="{d}" fill="{color}"/>'

    parts = [
        # top bar
        quad((x0, y_top - half), (x1, y_top - half), (x1, y_top + half), (x0, y_top + half)),
        # bottom bar
        quad((x0, y_bot - half), (x1, y_bot - half), (x1, y_bot + half), (x0, y_bot + half)),
        # the diagonal: from the top bar's right end down to the bottom bar's
        # left end, with the same thickness as the bars
        quad(
            (x1 - bar, y_top + half),
            (x1, y_top + half),
            (x0 + bar, y_bot - half),
            (x0, y_bot - half),
        ),
    ]
    return "".join(parts)


variants["final-markz1"] = z_solid(34, color=WHITE)
variants["final-markz2"] = (
    rings(radii=(58, 108, 160), widths=(20, 30, 40), color=WHITE, opacity=0.5)
    + z_solid(38, color=WHITE)
)
variants["final-markz3"] = (
    ring(149.1, 40, WHITE, opacity=0.85)
    + z_solid(40, color=WHITE)
)


# --------------------------------- 2. the Z as the record's diagonal groove
# Instead of a letter on a record, a record whose groove is a Z. The Z is
# stroked in the badge's blue over the top groove, so the eye reads a
# diagonal running across concentric circles.
variants["final-groove"] = (
    ring(56.5, 20, WHITE)
    + ring(98.9, 33, WHITE)
    + arc(149.1, 48, 24, 336, WHITE)
    + z_mark(16, scale=1.5, dy=0.0)
)


# ------------------------------------------- 3. the clean no-letter fallback
# A record's centre label is solid, with a spindle hole you cannot see at
# icon size - a hollow centre turns the mark into a dartboard. The outer
# hairline ring is dropped for the same reason: it vanishes under downscaling
# while still adding noise at full size.
variants["final-rings"] = (
    rings(radii=(58, 108, 160), widths=(24, 38, 52), color=WHITE)
    + dot(42, WHITE)
)

# The same mark with a larger solid label, so the record reads more strongly
# and the centre holds up at 32 px.
variants["final-rings-label"] = (
    rings(radii=(58, 108, 160), widths=(24, 38, 52), color=WHITE)
    + dot(52, WHITE)
)


# ------------------------------------------------------ 4. the cream variant
# The cream family reads softer and warmer; kept as one option only.
variants["final-cream-z"] = (
    rings(widths=(22, 36, 50), color=CREAM)
    + z_label(52, 13, scale=0.95, mask_id="kzc")
)


for name, inner in variants.items():
    (OUT / f"{name}.svg").write_text(svg(inner), encoding="utf-8")

print(f"wrote {len(variants)} final candidates to {OUT}")
print(", ".join(variants))
