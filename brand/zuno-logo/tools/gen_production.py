"""
Zuno DJ - the production logo.

The mark
--------
A rounded-square badge carrying three concentric ring outlines and a solid
record label at the centre, with a Z knocked out of the label. It is Zen's
mark - the badge, the three rings of increasing weight, the cream ink - with
the hollow centre filled in as a record label, and Zuno's own letter cut out
of it.

  badge    rounded square, rx 118 in a 512 artboard, on Zuno's warm ramp
  rings    r 56.51 / 98.87 / 149.13, widths 12.60 / 21.00 / 29.39
           (Zen's own numbers, scaled from its 1024 artboard)
  label    a solid cream disc, r 44, the centre of a record
  Z        cut out of the label, square-cut so its counters stay open

Why the label rather than a bare letter: at 32 px a cream letter standing on
the gradient smears into the field, and its diagonal runs into the innermost
ring. On a solid label the Z has a ground to sit on, keeps its counters at
every size, and the mark reads as a record and as a letter at once.

The palette
-----------
The badge is a FLAT fill in Zuno's brand colour - no gradient. Two colourways
are offered, because Zuno has two brand colours: the theme's magenta
(#ff00ff, which global.css calls "the brand accent - the one colour carried
over from the old identity") and the ghost mascot's orange (#F29762). The
rings and the record label stay in Zen's cream (#F2F0E3).

Sizes
-----
The Z survives to 32 px. Below that the label becomes a plain cream dot and
the letter is noise, so 16 px and 24 px use the plain-label form instead.

Run:  python gen_production.py
"""
from __future__ import annotations

import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
FINAL = ROOT / "final"
FINAL.mkdir(parents=True, exist_ok=True)

C = 256.0

CREAM = "#F2F0E3"

# The badge is a flat fill, not the ramp. Zuno has two brand colours to
# choose from and both are offered:
#
#   magenta  #ff00ff - the app's own theme token, documented in global.css
#             as "the brand accent - the one colour carried over from the
#             old identity"
#   orange   #F29762 - the ghost mascot's headphone cup, the colour the
#             brand is actually seen in
#
# Override with:  python gen_production.py --color #F29762
DEFAULT_COLOR = "#ff00ff"
COLORWAYS = {
    "magenta": "#ff00ff",
    "orange": "#F29762",
}

ZEN_R = (56.51, 98.87, 149.13)
ZEN_W = (12.60, 20.996, 29.39)

LABEL_R = 44.0
Z_W = 48.0
Z_H = 36.0
Z_STROKE = 12.0

RX = 118.0


def rings(color: str = CREAM) -> str:
    return "".join(
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="none" stroke="{color}" '
        f'stroke-width="{w:.2f}"/>'
        for r, w in zip(ZEN_R, ZEN_W)
    )


def z_path(color: str, stroke: float = Z_STROKE) -> str:
    """A Z drawn as a stroke. Square caps and joins so the counters stay open
    when the mark is scaled down."""
    hw = Z_W / 2
    hh = Z_H / 2
    pts = [
        (C - hw, C - hh),
        (C + hw, C - hh),
        (C - hw, C + hh),
        (C + hw, C + hh),
    ]
    d = "M " + " L ".join(f"{x:.2f} {y:.2f}" for x, y in pts)
    return (
        f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{stroke:.2f}" '
        f'stroke-linecap="butt" stroke-linejoin="miter"/>'
    )


def label_with_z(r: float = LABEL_R) -> str:
    """The cream record label with the Z cut out of it.

    The mask paints the disc WHITE so it shows, and the letter BLACK so it is
    cut away.
    """
    return (
        f'<defs><mask id="kz">'
        f'<rect width="512" height="512" fill="black"/>'
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="white"/>'
        f"{z_path('black')}"
        f"</mask></defs>"
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="{CREAM}" mask="url(#kz)"/>'
    )


def label(r: float = LABEL_R) -> str:
    """The plain record label, for the sizes too small to carry a letter."""
    return f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="{CREAM}"/>'


def badge(inner: str, size: int = 512, color: str = DEFAULT_COLOR) -> str:
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" '
        f'viewBox="0 0 512 512">'
        f'<rect width="512" height="512" rx="{RX:.0f}" fill="{color}"/>'
        f"{inner}</svg>"
    )


def mark(inner: str, size: int = 512) -> str:
    """The mark without its badge - for use on the app's dark surfaces."""
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" '
        f'viewBox="0 0 512 512">'
        f'<defs><mask id="kz">'
        f'<rect width="512" height="512" fill="black"/>'
        f'<circle cx="{C}" cy="{C}" r="{LABEL_R:.2f}" fill="white"/>'
        f"{z_path('black')}"
        f"</mask></defs>"
        f"{rings()}"
        f'<circle cx="{C}" cy="{C}" r="{LABEL_R:.2f}" fill="{CREAM}" mask="url(#kz)"/>'
        f"</svg>"
    )


def mono(inner: str, size: int = 512, ink: str = CREAM, color: str = DEFAULT_COLOR) -> str:
    """One-colour mark on a transparent ground, for stamps and print.

    On a one-colour badge the rings cannot be drawn in the ink - they would
    be the same colour as the ground and vanish. So the badge is solid ink
    with the rings, the label and the Z all cut out of it: the rings and the
    label become holes, and the Z is cut back into the label so the letter
    reads as solid ink again.
    """
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" '
        f'viewBox="0 0 512 512">'
        f'<defs>'
        f'<mask id="kz">'
        f'<rect width="512" height="512" fill="white"/>'
        f"{rings('black')}"
        f'<circle cx="{C}" cy="{C}" r="{LABEL_R:.2f}" fill="black"/>'
        f"{z_path('white')}"
        f"</mask>"
        f"</defs>"
        f'<rect width="512" height="512" rx="{RX:.0f}" fill="{color}" mask="url(#kz)"/>'
        f"</svg>"
    )


# ------------------------------------------------------------------ write
def build(color: str) -> dict[str, str]:
    return {
        # the badge
        "zuno-dj-logo.svg": badge(rings() + label_with_z(), color=color),
        "zuno-dj-logo-1024.svg": badge(rings() + label_with_z(), size=1024, color=color),
        # the small-size form, for 16 and 24 px
        "zuno-dj-logo-small.svg": badge(rings() + label(), color=color),
        # the badge without a background, for dark surfaces
        "zuno-dj-mark.svg": mark(""),
        # one colour
        "zuno-dj-logo-mono.svg": mono("", color=color),
    }


def main() -> None:
    import argparse

    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--color",
        default=DEFAULT_COLOR,
        help="the flat badge colour (default: %(default)s)",
    )
    ap.add_argument(
        "--colorway",
        choices=sorted(COLORWAYS),
        help="named colourway: " + ", ".join(f"{k}={v}" for k, v in COLORWAYS.items()),
    )
    args = ap.parse_args()

    color = COLORWAYS.get(args.colorway or "", args.color).upper()

    outputs = build(color)
    for name, markup in outputs.items():
        (FINAL / name).write_text(markup, encoding="utf-8")

    print(f"wrote {len(outputs)} production files to {FINAL}  (badge {color})")
    for name in outputs:
        print("  ", name)


if __name__ == "__main__":
    main()
