"""
Zuno DJ - radial mark generator (Zen Browser radial logo family).

The Zen Browser has two marks. This builds the RADIAL one: concentric rings of
increasing stroke weight on a rounded-square badge, which reads as a target,
a vinyl record, or a DJ platter.

Reference geometry comes from the official Zen branding archive
(https://github.com/zen-browser/branding-archive, Official/SVG/Zen-3D-Colored.svg):
    circle r=113 w=25.2 | r=198 w=42.0 | r=298 w=58.8   (in a 1024 space)
scaled here into a 512 space.

Everything is authored in a 512x512 badge space, matching the earlier
diagonal concepts so the two families can be compared directly.

Run:  python gen_radial.py
"""
from __future__ import annotations

import math
import pathlib

OUT = pathlib.Path(__file__).resolve().parent.parent / "concepts"
OUT.mkdir(parents=True, exist_ok=True)

# ---------------------------------------------------------------- palette
GRAD = [("#2A1AE8", 0.0), ("#6D28D9", 0.38), ("#D91BE8", 0.72), ("#FF6B3D", 1.0)]
GRAD_STOPS = "".join(f'<stop offset="{o}" stop-color="{c}"/>' for c, o in GRAD)
GRAD_2 = [("#FF6B3D", 0.0), ("#D91BE8", 0.34), ("#6D28D9", 0.68), ("#2A1AE8", 1.0)]
GRAD_2_STOPS = "".join(f'<stop offset="{o}" stop-color="{c}"/>' for c, o in GRAD_2)

CREAM = "#F2F0E3"
WHITE = "#FFFFFF"
BG = "#0B0A10"

C = 256.0  # badge centre

# Zen ring geometry scaled from 1024 -> 512
ZEN_RADII = (56.5, 98.9, 149.1)
ZEN_WIDTHS = (12.6, 21.0, 29.4)


# ---------------------------------------------------------------- helpers
def svg(inner, badge=True, grad=GRAD_STOPS, rx=118, size=512, bg=BG, extra_defs=""):
    if badge:
        head = (
            f'<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">{grad}</linearGradient>'
            f"{extra_defs}</defs>"
            f'<rect width="512" height="512" rx="{rx}" fill="url(#bg)"/>'
        )
    else:
        head = f"<defs>{extra_defs}</defs>" if extra_defs else ""
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" '
        f'viewBox="0 0 512 512">{head}{inner}</svg>'
    )


def ring(r, w, color=WHITE, opacity=1.0, dash=None, dashoffset=None):
    d = f' stroke-dasharray="{dash}"' if dash else ""
    do = f' stroke-dashoffset="{dashoffset}"' if dashoffset is not None else ""
    return (
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="none" stroke="{color}" '
        f'stroke-width="{w:.2f}" opacity="{opacity}"{d}{do}/>'
    )


def dot(r, color=WHITE, cx=C, cy=C):
    return f'<circle cx="{cx:.2f}" cy="{cy:.2f}" r="{r:.2f}" fill="{color}"/>'


def arc(r, w, a0, a1, color=WHITE):
    """Open arc from angle a0 to a1 (degrees, 0 = east, ccw)."""
    def pt(a):
        rad = math.radians(a)
        return (C + r * math.cos(rad), C - r * math.sin(rad))

    x0, y0 = pt(a0)
    x1, y1 = pt(a1)
    large = 1 if (a1 - a0) % 360 > 180 else 0
    sweep = 1 if a1 > a0 else 0
    return (
        f'<path d="M {x0:.2f},{y0:.2f} A {r:.2f},{r:.2f} 0 {large} {sweep} {x1:.2f},{y1:.2f}" '
        f'fill="none" stroke="{color}" stroke-width="{w:.2f}" stroke-linecap="round"/>'
    )


def ribbon_poly(points, widths, color=WHITE):
    """Filled ribbon along a centreline with per-point widths (tapered strokes)."""
    n = len(points)
    if n < 2:
        return ""
    left, right = [], []
    for i, (x, y) in enumerate(points):
        if i == 0:
            dx, dy = points[1][0] - x, points[1][1] - y
        elif i == n - 1:
            dx, dy = x - points[-2][0], y - points[-2][1]
        else:
            dx, dy = points[i + 1][0] - points[i - 1][0], points[i + 1][1] - points[i - 1][1]
        L = math.hypot(dx, dy) or 1.0
        nx, ny = -dy / L, dx / L
        hw = widths[i] / 2
        left.append((x + nx * hw, y + ny * hw))
        right.append((x - nx * hw, y - ny * hw))

    def seg(pts):
        return " ".join(f"L {x:.2f},{y:.2f}" for x, y in pts)

    d = f"M {left[0][0]:.2f},{left[0][1]:.2f} {seg(left[1:])} "
    d += f"L {right[-1][0]:.2f},{right[-1][1]:.2f} {seg(reversed(right[:-1]))} Z"
    return f'<path d="{d}" fill="{color}"/>'


def waveform_ring(r, w, lobes=16, amp=9, phase=0.0, color=WHITE, samples=240):
    """A circular ring whose radius pulses like an audio waveform."""
    pts, widths = [], []
    for i in range(samples + 1):
        t = i / samples
        a = 2 * math.pi * t
        rr = r + amp * math.sin(lobes * a + phase)
        pts.append((C + rr * math.cos(a), C - rr * math.sin(a)))
        widths.append(w)
    return ribbon_poly(pts, widths, color)


def spiral(r0, r1, turns, w, color=WHITE, taper=0.35, samples=400):
    """Single Archimedean groove - reads as a vinyl record."""
    pts, widths = [], []
    for i in range(samples + 1):
        t = i / samples
        a = 2 * math.pi * turns * t
        rr = r0 + (r1 - r0) * t
        pts.append((C + rr * math.cos(a), C - rr * math.sin(a)))
        widths.append(w * (1 - taper * t))
    return ribbon_poly(pts, widths, color)


def z_path(dx=0, dy=0, scale=1.0):
    """A Z drawn as one stroked path (top bar, diagonal, bottom bar)."""
    def p(x, y):
        return (C + (x - C) * scale + dx, C + (y - C) * scale + dy)

    a = p(150, 168)
    b = p(322, 148)
    c = p(158, 358)
    d = p(330, 338)
    return (
        f"M {a[0]:.2f},{a[1]:.2f} L {b[0]:.2f},{b[1]:.2f} "
        f"L {c[0]:.2f},{c[1]:.2f} L {d[0]:.2f},{d[1]:.2f}"
    )


def knockout(z_stroke_width, z_d="", mask_id="km"):
    """Defs block that knocks a Z-shaped channel out of whatever it masks."""
    return (
        f'<mask id="{mask_id}" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">'
        f'<rect width="512" height="512" fill="#fff"/>'
        f'<path d="{z_d or z_path()}" stroke="#000" stroke-width="{z_stroke_width}" '
        f'fill="none" stroke-linecap="round" stroke-linejoin="round"/></mask>'
    )


def rings(radii=None, widths=None, color=WHITE, opacity=1.0):
    radii = radii or ZEN_RADII
    widths = widths or ZEN_WIDTHS
    return "".join(
        ring(r, w, color, opacity) for r, w in zip(radii, widths)
    )


# ---------------------------------------------------------------- variants
variants: dict[str, str] = {}

# 0. exact Zen radial (cream rings, Zen-style gradient) - the control
variants["rad-zen"] = rings(color=CREAM)

# 1. same geometry, pure white rings on the Zuno gradient
variants["rad-plain"] = rings(color=WHITE)

# 2. vinyl: rings plus a solid centre label
variants["rad-vinyl"] = rings(color=WHITE) + dot(26, WHITE)

# 3. vinyl with the label in the badge colour (knocked-out centre)
variants["rad-label"] = rings(color=WHITE) + dot(26, "#2A1AE8")

# 4. outer groove as an audio waveform
variants["rad-wave"] = (
    ring(ZEN_RADII[0], ZEN_WIDTHS[0], WHITE)
    + ring(ZEN_RADII[1], ZEN_WIDTHS[1], WHITE)
    + waveform_ring(ZEN_RADII[2], ZEN_WIDTHS[2], lobes=7, amp=11, color=WHITE)
)

# 5. every ring as a waveform, three different lobe counts
variants["rad-wave-all"] = (
    waveform_ring(ZEN_RADII[0], ZEN_WIDTHS[0], lobes=4, amp=7, color=WHITE)
    + waveform_ring(ZEN_RADII[1], ZEN_WIDTHS[1], lobes=6, amp=9, color=WHITE)
    + waveform_ring(ZEN_RADII[2], ZEN_WIDTHS[2], lobes=8, amp=11, color=WHITE)
)

# 6. a single spiral groove - pure vinyl
variants["rad-spiral"] = spiral(20, 158, 2.4, 17, WHITE, taper=0.25)

# 7. two counter-turning grooves, one inside the other
variants["rad-spiral2"] = spiral(22, 108, 1.9, 15, WHITE, taper=0.2) + spiral(
    118, 158, 0.45, 15, WHITE, taper=0.0
)

# 8. outer ring broken - a "now playing" spinner
variants["rad-gap"] = (
    ring(ZEN_RADII[0], ZEN_WIDTHS[0], WHITE)
    + ring(ZEN_RADII[1], ZEN_WIDTHS[1], WHITE)
    + arc(ZEN_RADII[2], ZEN_WIDTHS[2], 38, 322, WHITE)
)

# 9. Zen rings with a Z-shaped scratch knocked through them
variants["rad-zscratch"] = (
    f'<g mask="url(#km)">{rings(color=WHITE)}</g>'
)

# 10. the Z scratch in white, drawn over the rings
variants["rad-zline"] = (
    rings(color=WHITE)
    + f'<path d="{z_path()}" stroke="{WHITE}" stroke-width="13" fill="none" '
    f'stroke-linecap="round" stroke-linejoin="round"/>'
)

# 11. bolder rings
variants["rad-thick"] = rings(widths=(18, 30, 42), color=WHITE)

# 12. lighter rings
variants["rad-thin"] = rings(widths=(9, 15, 21), color=WHITE)

# 13. each ring split into two arcs - a stereo pair
variants["rad-split"] = (
    arc(ZEN_RADII[0], ZEN_WIDTHS[0], 8, 172, WHITE)
    + arc(ZEN_RADII[0], ZEN_WIDTHS[0], 188, 352, WHITE)
    + arc(ZEN_RADII[1], ZEN_WIDTHS[1], 8, 172, WHITE)
    + arc(ZEN_RADII[1], ZEN_WIDTHS[1], 188, 352, WHITE)
    + arc(ZEN_RADII[2], ZEN_WIDTHS[2], 8, 172, WHITE)
    + arc(ZEN_RADII[2], ZEN_WIDTHS[2], 188, 352, WHITE)
)

# 14. rings plus an orbiting dot - the "needle" on the record
variants["rad-orbit"] = rings(color=WHITE) + dot(16, WHITE, C + 149, C)

# 15. VU-meter dots riding the middle ring
variants["rad-vu"] = rings(color=WHITE) + "".join(
    dot(11, WHITE, C + 98.9 * math.cos(math.radians(a)), C - 98.9 * math.sin(math.radians(a)))
    for a in (200, 250, 300)
)

# 16. concentric rings in the gradient instead of white
variants["rad-grad"] = (
    f'<defs><linearGradient id="rg" x1="0" y1="0" x2="1" y2="1">{GRAD_2_STOPS}</linearGradient></defs>'
    + "".join(
        f'<circle cx="{C}" cy="{C}" r="{r:.2f}" fill="none" stroke="url(#rg)" stroke-width="{w:.2f}"/>'
        for r, w in zip(ZEN_RADII, ZEN_WIDTHS)
    )
)

# 17. Zen rings knocked through by a Z, on a dark badge (negative space reads harder)
variants["rad-zdark"] = (
    f'<g mask="url(#km)">{rings(color=CREAM)}</g>'
)

# 18. a record seen from above: rings + spindle hole + a highlight arc
variants["rad-record"] = (
    rings(color=WHITE)
    + dot(13, WHITE)
    + arc(176, 11, 200, 268, WHITE, )
)

# 19. rings pushed apart, more breathing room
variants["rad-wide"] = rings(radii=(52, 104, 158), widths=(12, 19, 26), color=WHITE)


# the Z-knockout variants need the mask defs
Z_MASK = knockout(13)
for name in ("rad-zscratch", "rad-zdark"):
    variants[name] = Z_MASK + variants[name]

for name, inner in variants.items():
    (OUT / f"{name}.svg").write_text(svg(inner), encoding="utf-8")

if __name__ == "__main__":
    print(f"wrote {len(variants)} radial variants to {OUT}")
    print(", ".join(variants))
