"""
Zuno DJ - logo mark generator (Zen-browser-inspired ribbon Z).

Emits SVG mark variants into ../concepts/ for visual comparison.
Everything is authored in a 512x512 badge space.
"""
import math, os, pathlib

OUT = pathlib.Path(__file__).resolve().parent.parent / "concepts"
OUT.mkdir(parents=True, exist_ok=True)

# ---------------------------------------------------------------- palette
GRAD = [("#2A1AE8", 0.0), ("#6D28D9", 0.38), ("#D91BE8", 0.72), ("#FF6B3D", 1.0)]
GRAD_STOPS = "".join(
    f'<stop offset="{o}" stop-color="{c}"/>' for c, o in GRAD
)

# ---------------------------------------------------------------- geometry helpers
def rot180(p, c=(256, 256)):
    return (2 * c[0] - p[0], 2 * c[1] - p[1])


def smooth_path(pts, closed=False, tension=1.0):
    """Catmull-Rom through pts -> cubic bezier path data."""
    if len(pts) < 2:
        return ""
    p = [pts[0]] + list(pts) + [pts[-1]]
    d = [f"M {pts[0][0]:.2f},{pts[0][1]:.2f}"]
    for i in range(len(pts) - 1):
        p0, p1, p2, p3 = p[i], p[i + 1], p[i + 2], p[i + 3]
        c1 = (p1[0] + (p2[0] - p0[0]) / 6 * tension, p1[1] + (p2[1] - p0[1]) / 6 * tension)
        c2 = (p2[0] - (p3[0] - p1[0]) / 6 * tension, p2[1] - (p3[1] - p1[1]) / 6 * tension)
        d.append(
            f"C {c1[0]:.2f},{c1[1]:.2f} {c2[0]:.2f},{c2[1]:.2f} {p2[0]:.2f},{p2[1]:.2f}"
        )
    return " ".join(d)


def ribbon(pts, width, color="#FFFFFF", cap="round"):
    return (
        f'<path d="{smooth_path(pts)}" fill="none" stroke="{color}" '
        f'stroke-width="{width}" stroke-linecap="{cap}" stroke-linejoin="round"/>'
    )


def wedge(a, b, r, a_fwd=0.60, b_back=1.10, color="#FFFFFF"):
    """Bar from axis point a to axis point b, semicircular outer cap at a,
    diagonal cut at b ending in a forward-pointing tip."""
    (ax, ay), (bx, by) = a, b
    ux, uy = bx - ax, by - ay
    L = math.hypot(ux, uy)
    ux, uy = ux / L, uy / L
    nx, ny = -uy, ux  # normal
    tip = (bx + ux * a_fwd * r + nx * r, by + uy * a_fwd * r + ny * r)
    cut = (bx - ux * b_back * r - nx * r, by - uy * b_back * r - ny * r)
    top_outer = (ax + nx * r, ay + ny * r)
    bot_outer = (ax - nx * r, ay - ny * r)
    return (
        f'<path d="M {top_outer[0]:.2f},{top_outer[1]:.2f} '
        f"L {tip[0]:.2f},{tip[1]:.2f} "
        f"L {cut[0]:.2f},{cut[1]:.2f} "
        f"L {bot_outer[0]:.2f},{bot_outer[1]:.2f} "
        f"A {r:.2f},{r:.2f} 0 0 0 {top_outer[0]:.2f},{top_outer[1]:.2f} Z\" "
        f'fill="{color}"/>'
    )


def wave_line(p0, p1, amp, cycles=1.0, n=24, phase=0.0):
    """Sample a line from p0 to p1, offset perpendicular by a tapered sine."""
    (x0, y0), (x1, y1) = p0, p1
    dx, dy = x1 - x0, y1 - y0
    L = math.hypot(dx, dy)
    ux, uy = dx / L, dy / L
    nx, ny = -uy, ux
    pts = []
    for i in range(n + 1):
        t = i / n
        taper = math.sin(math.pi * t) ** 0.65  # 0 at both ends
        s = amp * taper * math.sin(2 * math.pi * cycles * t + phase)
        pts.append((x0 + dx * t + nx * s, y0 + dy * t + ny * s))
    return pts


# ---------------------------------------------------------------- svg wrapper
def svg(inner, badge=True, grad=GRAD_STOPS, rx=118, size=512, bg="#0B0A10"):
    if badge:
        head = (
            f'<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">{grad}</linearGradient></defs>'
            f'<rect width="512" height="512" rx="{rx}" fill="url(#bg)"/>'
        )
    else:
        head = ""
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" '
        f'viewBox="0 0 512 512">{head}{inner}</svg>'
    )


# ---------------------------------------------------------------- the mark
def mark(ribbon_pts=None, bar_a=None, bar_b=None, r=38, ribbon_w=54,
         wave_amp=0.0, cycles=1.0, bar_style="wedge"):
    """ribbon_pts: centerline of the corner-to-corner diagonal.
    bar_a/bar_b: axis end points of the upper-left wedge (bottom one is its
    180-degree rotation)."""
    parts = []
    if ribbon_pts is None:
        ribbon_pts = wave_line((120, 392), (392, 120), wave_amp, cycles)
    parts.append(ribbon(ribbon_pts, ribbon_w))
    if bar_a and bar_b:
        if bar_style == "wedge":
            parts.append(wedge(bar_a, bar_b, r))
            parts.append(wedge(rot180(bar_a), rot180(bar_b), r))
        else:
            parts.append(ribbon([bar_a, bar_b], r * 2))
            parts.append(ribbon([rot180(bar_a), rot180(bar_b)], r * 2))
    return "".join(parts)


# ---------------------------------------------------------------- variants
def zen_control():
    """The actual Zen Browser paths, scaled into our 512 grid (reference only)."""
    zen = (
        '<path d="M63.4352,57.677c-.0536,3.2125-2.7416,5.7589-5.9546,5.7589h-22.0762c-1.1221,0-1.8295-1.2103-1.2751-2.1859,1.4628-2.5738,4.3202-6.7829,8.5529-9.1539.4406-.2468,.9366-.3783,1.4416-.3783h13.4532c3.2692,0,5.9129,2.6774,5.8582,5.9591Z"/>'
        '<path d="M45.8707,18.7498c-1.4628,2.5738-4.3202,6.7829-8.5529,9.1539-.4406,.2468-.9366,.3783-1.4416,.3783h-13.3567c-3.213,0-5.901-2.5464-5.9546-5.7589-.0547-3.2817,2.589-5.9591,5.8582-5.9591h22.1726c1.1221,0,1.8295,1.2103,1.2751,2.1859Z"/>'
        '<path d="M22.4207,63.4375c-.7473,0-1.5065-.1438-2.2398-.4475-2.9896-1.2383-4.4093-4.6657-3.171-7.6551,1.9045-4.5977,4.6342-8.7196,8.1136-12.2511,3.6044-3.6585,7.8551-6.5172,12.6343-8.4968,6.5691-2.7211,11.6853-7.8373,14.4061-14.4061,1.2383-2.9896,4.6658-4.409,7.6551-3.171,2.9896,1.2383,4.4093,4.6657,3.171,7.6551-1.9045,4.5977-4.6342,8.7196-8.1136,12.2511-3.6044,3.6585-7.8551,6.5172-12.6343,8.4968-6.5691,2.7211-11.6853,7.8373-14.4061,14.4061-.9345,2.2562-3.1164,3.6185-5.4153,3.6185Z"/>'
    )
    return f'<g transform="scale(6.4)" fill="#FFFFFF">{zen}</g>'


def script_z(amp=24, cycles=1.0, phase=0.0, r=52, top=None, bot=None,
             diag=((288, 140), (210, 344)), n=18, taper=0.65):
    """One continuous ribbon that draws a Z: top bar, waved diagonal, bottom bar."""
    top = top or [(106, 162), (168, 143), (236, 136), (288, 140)]
    bot = bot or [(210, 344), (276, 366), (348, 364), (398, 342)]
    (x0, y0), (x1, y1) = diag
    dx, dy = x1 - x0, y1 - y0
    L = math.hypot(dx, dy)
    ux, uy = dx / L, dy / L
    nx, ny = -uy, ux
    pts = list(top)
    for i in range(n + 1):
        t = i / n
        w = amp * (math.sin(math.pi * t) ** taper) * math.sin(2 * math.pi * cycles * t + phase)
        pts.append((x0 + dx * t + nx * w, y0 + dy * t + ny * w))
    pts += list(bot)
    return ribbon(pts, r)


def wave_spline(p0, p1, amp, cycles=1.0, phase=0.0, n=20, bow=0.0, taper=0.65):
    """Line p0->p1 with a perpendicular wave and an optional bow (S-curve)."""
    (x0, y0), (x1, y1) = p0, p1
    dx, dy = x1 - x0, y1 - y0
    L = math.hypot(dx, dy)
    ux, uy = dx / L, dy / L
    nx, ny = -uy, ux
    pts = []
    for i in range(n + 1):
        t = i / n
        w = amp * (math.sin(math.pi * t) ** taper) * math.sin(2 * math.pi * cycles * t + phase)
        w += bow * math.sin(math.pi * t)
        pts.append((x0 + dx * t + nx * w, y0 + dy * t + ny * w))
    return pts


def z_mark(top_a, top_b, bot_a, bot_b, diag, r=20, band_w=40, bow=0.0,
           amp=0.0, cycles=1.0, phase=0.0, stroke="#FFFFFF", join=True):
    """True Z: two Zen-style wedge strokes + a flowing diagonal ribbon.

    join=True hides the stroke ends under the diagonal so the glyph reads as
    one continuous calligraphic form (Zen's mark does the same thing)."""
    parts = []
    band = wave_spline(diag[0], diag[1], amp, cycles, phase, bow=bow)
    if join:
        # extend the strokes under the band so the joints are seamless
        top_a = lerp(top_a, diag[0], 0.28)
        top_b = diag[0]
        bot_a = diag[1]
        bot_b = lerp(bot_b, diag[1], 0.28)
    parts.append(wedge(top_a, top_b, r, color=stroke))
    parts.append(wedge(bot_a, bot_b, r, color=stroke))
    parts.append(ribbon(band, band_w, color=stroke))
    return "".join(parts)


def lerp(a, b, t):
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)


def zen_literal(band_pts, dash_a, dash_b, r=19, band_w=54, stroke="#FFFFFF"):
    """Zen's own composition: one diagonal band + two short flanking dashes."""
    parts = [ribbon(band_pts, band_w, color=stroke)]
    parts.append(wedge(dash_a, dash_b, r, color=stroke))
    parts.append(wedge(rot180(dash_a), rot180(dash_b), r, color=stroke))
    return "".join(parts)


variants = {
    # reference
    "v0-zen-control": zen_control(),
    # faithful structure, our gradient
    "v1-faithful": mark(ribbon_pts=[(120, 392), (256, 256), (392, 120)],
                         bar_a=(150, 150), bar_b=(250, 132), r=36, ribbon_w=54),
    # bigger ribbon, wedges pulled toward the diagonal
    "v2-bigger": mark(ribbon_pts=[(116, 396), (256, 256), (396, 116)],
                      bar_a=(142, 156), bar_b=(250, 134), r=38, ribbon_w=58),
    # single ripple in the diagonal (audio nod)
    "v3-ripple": mark(ribbon_pts=wave_line((116, 396), (396, 116), 26, 1.0),
                        bar_a=(142, 156), bar_b=(250, 134), r=38, ribbon_w=58),
    # two ripples
    "v4-ripple2": mark(ribbon_pts=wave_line((116, 396), (396, 116), 22, 2.0),
                        bar_a=(142, 156), bar_b=(250, 134), r=38, ribbon_w=58),
    # wedge style swapped for capsules
    "v5-capsule": mark(ribbon_pts=[(116, 396), (256, 256), (396, 116)],
                        bar_a=(142, 156), bar_b=(250, 134), r=38, ribbon_w=58,
                        bar_style="capsule"),
    # lighter ribbon, larger negative space
    "v6-light": mark(ribbon_pts=[(122, 390), (256, 256), (390, 122)],
                      bar_a=(150, 158), bar_b=(246, 140), r=34, ribbon_w=48),
    # --- single-ribbon script Z with a wave in the diagonal ---
    "s1-wave24": script_z(amp=24, cycles=1.0),
    "s2-wave34": script_z(amp=34, cycles=1.0),
    "s3-wave16": script_z(amp=16, cycles=1.0),
    "s4-double": script_z(amp=22, cycles=2.0),
    "s5-phase": script_z(amp=26, cycles=1.0, phase=math.pi),
    "s6-nowave": script_z(amp=0, cycles=1.0),
    # --- true Z in Zen's material: wedge strokes + flowing diagonal ---
    "z1-plain": z_mark((104, 150), (330, 136), (168, 380), (404, 366),
                       ((332, 138), (170, 378)), r=22, band_w=44, bow=30),
    "z2-wave": z_mark((104, 150), (330, 136), (168, 380), (404, 366),
                       ((332, 138), (170, 378)), r=22, band_w=44, bow=30,
                       amp=20, cycles=1.0),
    "z3-wave2": z_mark((104, 150), (330, 136), (168, 380), (404, 366),
                        ((332, 138), (170, 378)), r=22, band_w=44, bow=30,
                        amp=15, cycles=2.0),
    "z4-heavier": z_mark((100, 146), (336, 130), (164, 384), (408, 370),
                         ((338, 132), (166, 382)), r=26, band_w=52, bow=34,
                         amp=20, cycles=1.0),
    "z5-light": z_mark((108, 152), (328, 140), (172, 376), (398, 364),
                       ((330, 142), (174, 374)), r=19, band_w=38, bow=26,
                       amp=18, cycles=1.0),
    "z6-nowave": z_mark((104, 150), (330, 136), (168, 380), (404, 366),
                         ((332, 138), (170, 378)), r=22, band_w=44, bow=30),
    # --- literal Zen composition with our own curves ---
    "n1-zen-lit": zen_literal(wave_spline((120, 390), (392, 122), 0, 1, bow=24),
                              (128, 166), (292, 142), r=20, band_w=52),
    "n2-zen-wave": zen_literal(wave_spline((120, 390), (392, 122), 20, 1, bow=24),
                               (128, 166), (292, 142), r=20, band_w=52),
}

for name, inner in variants.items():
    (OUT / f"{name}.svg").write_text(svg(inner), encoding="utf-8")

# contact sheet
cells = []
for name in variants:
    cells.append(
        f'<div class="cell dark"><img src="{name}.svg" width="200">'
        f"<small>{name}</small></div>"
    )
sizes = ""
for name in variants:
    for s in (64, 32):
        sizes += (
            f'<div class="cell dark"><img src="{name}.svg" width="{s}">'
            f"<small>{s}</small></div>"
        )
(OUT / "sheet3.html").write_text(
    "<!doctype html><meta charset='utf-8'>"
    "<style>body{background:#14121a;color:#e8e6f0;font:13px system-ui;margin:0;padding:28px}"
    ".row{display:flex;gap:20px;align-items:flex-end;margin-bottom:34px;flex-wrap:wrap}"
    ".cell{text-align:center}.cell small{display:block;margin-top:6px;opacity:.55}"
    ".dark{background:#0b0a10;padding:18px;border-radius:14px}</style>"
    f"<div class='row'>{''.join(cells)}</div><div class='row'>{sizes}</div>",
    encoding="utf-8",
)
print("wrote", len(variants), "variants to", OUT)
