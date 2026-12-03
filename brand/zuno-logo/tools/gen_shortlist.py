"""
Zuno DJ - the shortlist. Eight finalists, ready to be judged.

Where this comes from
---------------------
The brief is "a new logo for Zuno DJ that looks like the Zen browser logo".
The user's own note on the first radial family was "I'm liking rad thick and
rad vinyl" - so two things are already decided:

  * the FORM is Zen's: a rounded-square badge carrying three concentric ring
    outlines, no filled centre disc
  * the WEIGHT is on the bold side ("rad thick": widths 18/30/42)

What was still unresolved when the earlier sessions ran out of image budget:

  * Zen's exact geometry (radii 113/198/298, widths 25/42/59 in a 1024 space)
    against the earlier approximations, and where the rings should sit so the
    mark still reads at 16 px
  * whether the badge gradient should stay the deep blue -> magenta -> orange
    ramp the user liked, or move to a ramp built from Zuno's own colours

On that last point: the blue-magenta-orange ramp does not appear anywhere in
the Zuno repo. The app's own brand colours are the ghost mascot's cream
(#FEFCF3) and orange (#F29762 / #FDA886), the magenta accent (#ff00ff) that
survives in the theme tokens, and the crimson (#FF0034) the screenshots show.
Both ramps are offered here so the choice is made by eye, not by argument.

Candidates
----------
  a  zen-exact     Zen's own numbers, cream rings on the blue-magenta ramp
  b  zen-thick     Zen's radii, the bold weights the user liked
  c  zen-vinyl     Zen's radii + a filled centre label - the record reading
  d  zen-tight     rings pulled in, so they hold weight at 16 px
  e  zuno-ramp     'zen-thick' on an orange -> magenta ramp built from Zuno
  f  zuno-vinyl    'zen-vinyl' on the same Zuno ramp
  g  zuno-zen      Zen's exact numbers on the Zuno ramp
  h  zen-z         Zen's rings with a Z punched out of the centre field

Run:  python gen_shortlist.py
"""
from __future__ import annotations

import pathlib

OUT = pathlib.Path(__file__).resolve().parent.parent / "concepts"
OUT.mkdir(parents=True, exist_ok=True)

C = 256.0

# ----------------------------------------------------------------- palette
CREAM = "#F2F0E3"
WHITE = "#FFFFFF"

# The ramp the user responded to ("rad thick", "rad vinyl").
RAMP_BLUE = [
    ("#2A1AE8", 0.0),
    ("#6D28D9", 0.38),
    ("#D91BE8", 0.72),
    ("#FF6B3D", 1.0),
]

# A ramp built from Zuno's own colours: the mascot's orange warming into the
# magenta the theme still carries.
RAMP_ZUNO = [
    ("#FF8A4C", 0.0),
    ("#F2557A", 0.42),
    ("#D91BE8", 0.74),
    ("#2A1AE8", 1.0),
]


def stops(ramp) -> str:
    return "".join(
        f'<stop offset="{o}" stop-color="{c}"/>' for c, o in ramp
    )


# ----------------------------------------------------------------- geometry
# Zen's own numbers, scaled from its 1024 artboard to this 512 one.
ZEN_R = (56.51, 98.87, 149.13)
ZEN_W = (12.60, 20.996, 29.39)

# The bold weights the user liked in the radial family.
BOLD_W = (18.0, 30.0, 42.0)

# Pulled in, so the outermost ring's outer edge sits further from the badge
# edge and the mark keeps more of its weight at 16 px.
TIGHT_R = (52.0, 92.0, 138.0)
TIGHT_W = (14.0, 24.0, 34.0)


def rings(radii, widths, color=CREAM) -> str:
    return "".join(
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="none" stroke="{color}" '
        f'stroke-width="{w:.2f}"/>'
        for r, w in zip(radii, widths)
    )


def disc(r: float, color: str = CREAM) -> str:
    """The centre label of a record."""
    return f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="{color}"/>'


def z_knockout(size: float, width: float, color: str) -> str:
    """A Z punched out of a filled centre label, as a real hole."""
    half_w = size * 0.25
    half_h = size * 0.22
    pts = [
        (C - half_w, C - half_h),
        (C + half_w, C - half_h),
        (C - half_w, C + half_h),
        (C + half_w, C + half_h),
    ]
    d = "M " + " L ".join(f"{x:.2f} {y:.2f}" for x, y in pts)
    return (
        f'<defs><mask id="kz">'
        f'<rect width="512" height="512" fill="black"/>'
        f'<circle cx="{C}" cy="{C}" r="{size:.2f}" fill="white"/>'
        f'<path d="{d}" stroke="black" stroke-width="{width:.2f}" fill="none" '
        f'stroke-linecap="round" stroke-linejoin="round"/>'
        f"</mask></defs>"
        f'<circle cx="{C}" cy="{C}" r="{size:.2f}" fill="{color}" mask="url(#kz)"/>'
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

variants["a-zen-exact"] = svg(rings(ZEN_R, ZEN_W), RAMP_BLUE)
variants["b-zen-thick"] = svg(rings(ZEN_R, BOLD_W), RAMP_BLUE)
variants["c-zen-vinyl"] = svg(rings(ZEN_R, ZEN_W) + disc(26.0), RAMP_BLUE)
variants["d-zen-tight"] = svg(rings(TIGHT_R, TIGHT_W), RAMP_BLUE)

variants["e-zuno-thick"] = svg(rings(ZEN_R, BOLD_W), RAMP_ZUNO)
variants["f-zuno-vinyl"] = svg(rings(ZEN_R, ZEN_W) + disc(26.0), RAMP_ZUNO)
variants["g-zuno-zen"] = svg(rings(ZEN_R, ZEN_W), RAMP_ZUNO)
variants["h-zen-z"] = svg(rings(ZEN_R, ZEN_W) + z_knockout(44.0, 13.0, CREAM), RAMP_BLUE)

for name, markup in variants.items():
    (OUT / f"{name}.svg").write_text(markup, encoding="utf-8")

print(f"wrote {len(variants)} shortlist candidates to {OUT}")
print(", ".join(variants))
