"""
Render logo concepts into labeled contact sheets.

The NIM gateway behind the model caps one request at 8 image parts, so reading
N concept renders one by one breaks the request. A contact sheet puts every
concept into ONE image, so a whole family costs a single image slot and can
still be compared side by side.

Usage:
    python render_sheet.py --concepts z1 z2 z3 --out sheet.png
    python render_sheet.py --concepts "*.svg" --out sheet.png --cols 6 --size 200
    python render_sheet.py --concepts z1 z2 --out sheet.png --sizes 200 64 32

Each sheet is also rendered with every mark at a small size, because a logo
that only reads at 200px is not a logo.
"""
from __future__ import annotations

import argparse
import html
import os
import pathlib
import shutil
import subprocess
import sys

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

CONCEPTS = pathlib.Path(__file__).resolve().parent.parent / "concepts"

CHROME_CANDIDATES = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]

PAGE_CSS = """
body{background:#14121a;color:#e8e6f0;font:13px system-ui,-apple-system,Segoe UI,sans-serif;
     margin:0;padding:28px}
.row{display:flex;gap:20px;align-items:flex-end;margin-bottom:34px;flex-wrap:wrap}
.cell{text-align:center}
.cell small{display:block;margin-top:6px;opacity:.55;letter-spacing:.02em}
.dark{background:#0b0a10;padding:18px;border-radius:14px}
.light{background:#f4f3f7;padding:18px;border-radius:14px}
.light small{color:#333}
.h{font-size:12px;opacity:.4;margin:0 0 12px;text-transform:uppercase;letter-spacing:.12em}
"""


def find_chrome() -> str:
    for p in CHROME_CANDIDATES:
        if os.path.exists(p):
            return p
    found = shutil.which("chrome") or shutil.which("msedge") or shutil.which("chromium")
    if not found:
        raise SystemExit("no Chrome/Edge found")
    return found


def cell(name: str, size: int, theme: str) -> str:
    label = html.escape(name)
    return (
        f'<div class="cell {theme}"><img src="{name}.svg" width="{size}" height="{size}">'
        f"<small>{label} · {size}</small></div>"
    )


def build_html(names: list[str], sizes: list[int], cols: int, light: bool) -> str:
    rows: list[str] = []
    for size in sizes:
        theme = "light" if light else "dark"
        chunk: list[str] = []
        for name in names:
            chunk.append(cell(name, size, theme))
        rows.append(f'<div class="row">{"".join(chunk)}</div>')
    return (
        "<!doctype html><meta charset='utf-8'>"
        f"<style>{PAGE_CSS}</style>"
        + "".join(rows)
    )


def shoot(page_html: str, out_png: pathlib.Path, width: int, height: int) -> None:
    chrome = find_chrome()
    out_png = out_png.resolve()
    html_file = out_png.with_suffix(".html")
    html_file.write_text(page_html, encoding="utf-8")
    subprocess.run(
        [
            chrome,
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            f"--screenshot={out_png.as_posix()}",
            f"--window-size={width},{height}",
            "--virtual-time-budget=2000",
            html_file.as_uri(),
        ],
        check=True,
        capture_output=True,
        timeout=120,
    )


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--concepts", nargs="+", required=True, help="concept names (no .svg)")
    ap.add_argument("--out", default=None, help="output PNG path")
    ap.add_argument("--cols", type=int, default=6)
    ap.add_argument("--sizes", type=int, nargs="+", default=[200, 64, 32])
    ap.add_argument("--width", type=int, default=1500)
    ap.add_argument("--light", action="store_true", help="also render a light theme sheet")
    args = ap.parse_args()

    names: list[str] = []
    for raw in args.concepts:
        if any(ch in raw for ch in "*?["):
            names.extend(sorted(p.stem for p in CONCEPTS.glob(raw)))
        else:
            names.append(raw.replace(".svg", ""))

    missing = [n for n in names if not (CONCEPTS / f"{n}.svg").exists()]
    if missing:
        raise SystemExit(f"missing concept svg(s): {', '.join(missing)}")

    out = pathlib.Path(args.out) if args.out else CONCEPTS / "sheet.png"
    out.parent.mkdir(parents=True, exist_ok=True)

    page = build_html(names, args.sizes, args.cols, False)
    shoot(page, out, args.width, 1600)
    print(f"wrote {out} ({len(names)} concepts, sizes {args.sizes})")

    if args.light:
        light_out = out.with_name(out.stem + "-light.png")
        shoot(build_html(names, args.sizes, args.cols, True), light_out, args.width, 1600)
        print(f"wrote {light_out}")


if __name__ == "__main__":
    main()
