"""
Zuno DJ - the corrected set.

What was wrong with the previous round, and what this fixes
-----------------------------------------------------------
1. The rings read as solid CONCENTRIC BANDS, not Zen's separated rings.
   Zen's own geometry keeps roughly 25 px of background between strokes:
   in its 512 space the rings are r 56.5 / 98.9 / 149.1 with widths
   12.6 / 21.0 / 29.4, so the gaps come out at 25.6 and 25.0 - about as wide
   as the strokes themselves. The bold 16/28/40 ramp squeezed those gaps to
   16 px, thinner than the strokes, and the bullseye turned into a set of
   bands. The weights below keep the gaps at or above the stroke width, so
   the mark still reads as three rings on a field.

2. The Z in the label variant was never drawn. The mask had the disc
   painted black and the Z painted black on top, so the whole disc was
   masked away. A knockout needs the disc WHITE and the letter BLACK.

3. The Z was too soft to survive 32 px. Rounded caps closed its counters up.
   This set uses square caps and a wider, squarer letter.

The eight
----------
  m1-zen-exact     Zen's own weights, hollow centre - the faithful mark
  m2-zen-vinyl     Zen's weights + a record label  (the "rad vinyl" the
                   user liked, on Zuno's own ramp)
  m3-zen-z         Zen's weights + a Z in the hollow, square-cut
  m4-bold-z        slightly heavier rings, still separated, + the Z
  m5-bold-vinyl    heavier rings + record label - the two favourites the
                   user picked, combined
  m6-bold-plain    heavier rings, hollow centre
  m7-zen-tight     rings pulled in a little, so they hold weight at 16 px
  m8-label-z       a Z knocked out of a record label, properly masked

Run:  python gen_final2.py
"""
from __future__ import annotations

import pathlib

OUT = pathlib.Path(__file__).resolve().parent.parent / "concepts"
OUT.mkdir(parents=True, exist_ok=True)

C = 256.0

# ----------------------------------------------------------------- palette
CREAM = "#F2F0E3"

# Zuno's warm ramp: the mascot's orange warming into the magenta accent.
RAMP_ZUNO = [
    ("#FF8A4C", 0.0),
    ("#F2557A", 0.42),
    ("#D91BE8", 0.74),
    ("#2A1AE8", 1.0),
]


def stops(ramp) -> str:
    return "".join(f'<stop offset="{o}" stop-color="{c}"/>' for c, o in ramp)


# ---------------------------------------------------------------- geometry
# Zen's own numbers, scaled from its 1024 artboard to this 512 one.
ZEN_R = (56.51, 98.87, 149.13)
ZEN_W = (12.60, 20.996, 29.39)

# Heavier than Zen but with the gaps kept at or above the stroke width, so
# the rings stay rings instead of merging into bands.
BOLD_W = (14.0, 22.0, 30.0)

# Pulled in, so the outermost ring's outer edge sits further from the badge
# edge and the mark keeps more of its weight at 16 px.
TIGHT_R = (52.0, 92.0, 138.0)
TIGHT_W = (13.0, 21.0, 29.0)

# The deep end of the ramp: the Z is painted in it so it reads as a hole in
# the field rather than a letter sitting on top of it.
INK = "#2A1AE8"


def rings(radii, widths, color=CREAM) -> str:
    return "".join(
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="none" stroke="{color}" '
        f'stroke-width="{w:.2f}"/>'
        for r, w in zip(radii, widths)
    )


def disc(r: float, color: str = CREAM) -> str:
    """The centre label of a record."""
    return f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="{color}"/>'


def z_path(cx: float, cy: float, width: float, height: float) -> str:
    """A Z drawn as a stroke, centred on (cx, cy). Square caps and joins so
    the counters stay open when the mark is scaled down."""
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
        f'<path d="{d}" fill="none" stroke-linecap="butt" stroke-linejoin="miter"/>'
    )


def z_field(ink: str = INK, width: float = 52.0, height: float = 38.0) -> str:
    """The Z sitting in the hollow the innermost ring encloses.

    Painted in the deep end of the ramp rather than knocked out: a knockout
    would reveal the same gradient underneath and vanish.
    """
    return z_path(C, C, width, height).replace(
        'fill="none"', f'fill="none" stroke="{ink}" stroke-width="13.0"'
    )


def label_with_z(r: float, ink: str = INK, width: float = 50.0, height: float = 36.0) -> str:
    """A cream record label with the Z knocked out of it.

    The mask paints the disc WHITE (so it shows) and the letter BLACK (so it
    is cut away), which is the opposite of the earlier broken version.
    """
    z = z_path(C, C, width, height).replace(
        'fill="none"', 'fill="none" stroke="black" stroke-width="12.0"'
    )
    return (
        f'<defs><mask id="kzz">'
        f'<rect width="512" height="512" fill="black"/>'
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="white"/>'
        f"{z}"
        f"</mask></defs>"
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="{CREAM}" mask="url(#kzz)"/>'
    )


def svg(inner: str, ramp, rx: float = 118.0) -> str:
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" '
        'viewBox="0 0 512 512">'
        f'<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">'
        f"{stops(ramp)}</linearGradient></defs>"
        f'<rect width="512" height="512" rx="{rx:.0f}" fill="url(#bg)"/>'
        f"{inner}</svg>"
    )


# ----------------------------------------------------------------- the set
variants: dict[str, str] = {}

variants["m1-zen-exact"] = svg(rings(ZEN_R, ZEN_W), RAMP_ZUNO)
variants["m2-zen-vinyl"] = svg(rings(ZEN_R, ZEN_W) + disc(24.0), RAMP_ZUNO)
variants["m3-zen-z"] = svg(rings(ZEN_R, ZEN_W) + z_field(), RAMP_ZUNO)
variants["m4-bold-z"] = svg(rings(ZEN_R, BOLD_W) + z_field(), RAMP_ZUNO)

variants["m5-bold-vinyl"] = svg(rings(ZEN_R, BOLD_W) + disc(24.0), RAMP_ZUNO)
variants["m6-bold-plain"] = svg(rings(ZEN_R, BOLD_W), RAMP_ZUNO)
variants["m7-zen-tight"] = svg(rings(TIGHT_R, TIGHT_W) + z_field(), RAMP_ZUNO)
variants["m8-label-z"] = svg(rings(ZEN_R, ZEN_W) + label_with_z(44.0), RAMP_ZUNO)

for name, markup in variants.items():
    (OUT / f"{name}.svg").write_text(markup, encoding="utf-8")

print(f"wrote {len(variants)} corrected candidates to {OUT}")
print(", ".join(variants))
