"""
Zuno DJ - final round. Eight finalists, corrected after the shortlist review.

What the shortlist review and the sheet render actually showed
--------------------------------------------------------------
  * The form works. Zen's bullseye reads at 200/64/32 and survives as a
    silhouette at 16 px. The problem was never the geometry.
  * The user liked "rad thick" and "rad vinyl" - two separate candidates.
    Nothing in the set combined them. The heavy ring weights AND the record
    label is the obvious mark the user was reaching for and never saw.
  * The bold weights 18/30/42 read lumpy against Zen's radii: one dominant
    band, one thin one, one medium. The weight ramp has to climb steadily
    from the centre outwards or the bullseye looks broken.
  * The knocked-out Z was illegible - a blob, not a letter. It needs a much
    larger Z, and the label disc has to be big enough to hold it.
  * The deep blue -> magenta -> orange ramp appears nowhere in the Zuno repo.
    Zuno's own colours are the mascot's cream and orange, the magenta accent
    the theme still carries, and the crimson in the app screenshots. The warm
    ramp reads both more distinctive and more honestly Zuno, so it leads.

This round
----------
  a  zen-vinyl      Zen's own weights + record label, on Zuno's warm ramp
  b  bold-vinyl     a heavier ring ramp + record label - the two favourites
                    the user picked, combined
  c  bold-plain     the heavier ring ramp, hollow centre - keeps Zen's
                    hollow read but with the weight the user wanted
  d  steady-plain   Zen's weights with a steady ramp, hollow centre
  e  steady-vinyl   d + record label
  f  z-label        the Z knocked out of a record label, drawn large enough
                    to actually read
  g  z-field        the Z punched out of the gradient inside the innermost
                    ring - no label, the letter sits in the hollow
  h  zen-exact      Zen's geometry untouched, on Zuno's warm ramp

Run:  python gen_final_round.py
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

# The ramp the user responded to in the radial family.
RAMP_BLUE = [
    ("#2A1AE8", 0.0),
    ("#6D28D9", 0.38),
    ("#D91BE8", 0.72),
    ("#FF6B3D", 1.0),
]


def stops(ramp) -> str:
    return "".join(f'<stop offset="{o}" stop-color="{c}"/>' for c, o in ramp)


# ---------------------------------------------------------------- geometry
# Zen's own numbers, scaled from its 1024 artboard to this 512 one.
ZEN_R = (56.51, 98.87, 149.13)
ZEN_W = (12.60, 20.996, 29.39)

# The bold weights the user liked, but with a steady ramp instead of a lumpy
# one: each ring is clearly heavier than the one inside it.
BOLD_W = (16.0, 28.0, 40.0)

# Zen's weights nudged up in the middle so the progression reads evenly.
STEADY_W = (13.5, 24.0, 36.0)


def rings(radii, widths, color=CREAM) -> str:
    return "".join(
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="none" stroke="{color}" '
        f'stroke-width="{w:.2f}"/>'
        for r, w in zip(radii, widths)
    )


def disc(r: float, color: str = CREAM) -> str:
    """The centre label of a record."""
    return f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="{color}"/>'


def knockout(shape: str, color: str) -> str:
    """A shape punched out of a filled disc, as a real hole."""
    return (
        f'<defs><mask id="kz">'
        f'<rect width="512" height="512" fill="black"/>'
        f"{shape}"
        f"</mask></defs>"
        f'<circle cx="{C}" cy="{C}" r="46.00" fill="{color}" mask="url(#kz)"/>'
    )


def z_shape(cx: float, cy: float, width: float, height: float, stroke: float) -> str:
    """A Z drawn as a stroke, centred on (cx, cy)."""
    hw = width / 2
    hh = height / 2
    x0, x1 = cx - hw, cx + hw
    y0, y1 = cy - hh, cy + hh
    pts = [(x0, y0), (x1, y0), (x0, y1), (x1, y1)]
    d = "M " + " L ".join(f"{x:.2f} {y:.2f}" for x, y in pts)
    return (
        f'<path d="{d}" stroke="black" stroke-width="{stroke:.2f}" fill="none" '
        f'stroke-linecap="round" stroke-linejoin="round"/>'
    )


def z_field(ink: str = "#2A1AE8") -> str:
    """The Z sitting in the hollow the innermost ring encloses.

    It is painted in the deep end of the ramp rather than knocked out: a
    knockout would reveal the same gradient underneath and vanish.
    """
    hw, hh = 28.0, 20.0
    pts = [
        (C - hw, C - hh),
        (C + hw, C - hh),
        (C - hw, C + hh),
        (C + hw, C + hh),
    ]
    d = "M " + " L ".join(f"{x:.2f} {y:.2f}" for x, y in pts)
    return (
        f'<path d="{d}" stroke="{ink}" stroke-width="13.0" fill="none" '
        f'stroke-linecap="round" stroke-linejoin="round"/>'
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

variants["a-zen-vinyl"] = svg(rings(ZEN_R, ZEN_W) + disc(26.0), RAMP_ZUNO)
variants["b-bold-vinyl"] = svg(rings(ZEN_R, BOLD_W) + disc(26.0), RAMP_ZUNO)
variants["c-bold-plain"] = svg(rings(ZEN_R, BOLD_W), RAMP_ZUNO)
variants["d-steady-plain"] = svg(rings(ZEN_R, STEADY_W), RAMP_ZUNO)

variants["e-steady-vinyl"] = svg(rings(ZEN_R, STEADY_W) + disc(26.0), RAMP_ZUNO)
variants["f-z-label"] = svg(
    rings(ZEN_R, STEADY_W) + knockout(z_shape(C, C, 52.0, 38.0, 12.0), CREAM),
    RAMP_ZUNO,
)
variants["g-z-field"] = svg(rings(ZEN_R, STEADY_W) + z_field(), RAMP_ZUNO)
variants["h-zen-exact"] = svg(rings(ZEN_R, ZEN_W), RAMP_ZUNO)

for name, markup in variants.items():
    (OUT / f"{name}.svg").write_text(markup, encoding="utf-8")

print(f"wrote {len(variants)} final-round candidates to {OUT}")
print(", ".join(variants))
