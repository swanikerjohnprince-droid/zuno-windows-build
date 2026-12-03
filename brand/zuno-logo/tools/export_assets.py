"""
Export the Zuno DJ logo to PNGs, and build the Tauri icon set.

SVG -> PNG goes through headless Chrome: it is the only rasteriser on this
machine that renders SVG properly, and it is what the rest of the brand
tools already use.

The small sizes need care. The Z survives to 32 px, but below that the
letter is noise and the mark should fall back to the plain record label, so
16 px and 24 px are exported from the small-size SVG instead of the main
one.

Usage:
    python export_assets.py
    python export_assets.py --tauri-icons   # also write src-tauri/icons
"""
from __future__ import annotations

import argparse
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

ROOT = pathlib.Path(__file__).resolve().parent.parent
FINAL = ROOT / "final"
PNG = FINAL / "png"
REPO = ROOT.parent.parent

CHROME_CANDIDATES = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]

# The sizes a logo actually has to survive.
SIZES = [1024, 512, 256, 128, 64, 48, 32, 16]

# Below 32 px the letter cannot be read, so those use the plain label.
SMALL_SIZES = {24, 16}


def find_chrome() -> str:
    for p in CHROME_CANDIDATES:
        if os.path.exists(p):
            return p
    found = shutil.which("chrome") or shutil.which("msedge") or shutil.which("chromium")
    if not found:
        raise SystemExit("no Chrome/Edge found to rasterise SVG")
    return found


def svg_to_png(svg_path: pathlib.Path, size: int, out_path: pathlib.Path) -> pathlib.Path:
    """Rasterise an SVG at an exact pixel size with headless Chrome."""
    chrome = find_chrome()
    with tempfile.TemporaryDirectory() as tmp:
        html = pathlib.Path(tmp) / "page.html"
        html.write_text(
            f"<!doctype html><meta charset='utf-8'>"
            f"<style>html,body{{margin:0;background:transparent}}</style>"
            f"<img src='file:///{svg_path.resolve().as_posix()}' width='{size}' height='{size}'>",
            encoding="utf-8",
        )
        out = (pathlib.Path(tmp) / "out.png").resolve()
        subprocess.run(
            [
                chrome,
                "--headless=new",
                "--disable-gpu",
                "--hide-scrollbars",
                "--default-background-color=00000000",
                f"--screenshot={out.as_posix()}",
                f"--window-size={size},{size}",
                html.as_uri(),
            ],
            check=True,
            capture_output=True,
            timeout=90,
        )
        out_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(out, out_path)
    return out_path


def export_pngs() -> list[pathlib.Path]:
    main = FINAL / "zuno-dj-logo.svg"
    small = FINAL / "zuno-dj-logo-small.svg"
    mark = FINAL / "zuno-dj-mark.svg"

    written: list[pathlib.Path] = []
    for size in SIZES:
        src = small if size in SMALL_SIZES else main
        out = PNG / f"zuno-dj-logo-{size}.png"
        svg_to_png(src, size, out)
        written.append(out)
        print(f"  {out.name}  <- {src.name}")

    # the badge without a background, for the app's dark surfaces
    out = PNG / "zuno-dj-mark-512.png"
    svg_to_png(mark, 512, out)
    written.append(out)
    print(f"  {out.name}  <- zuno-dj-mark.svg")

    return written


def export_tauri_icons() -> None:
    """Write the Tauri icon set into src-tauri/icons."""
    icons = REPO / "src-tauri" / "icons"
    if not icons.exists():
        print(f"[skip] {icons} does not exist")
        return

    main = FINAL / "zuno-dj-logo.svg"
    small = FINAL / "zuno-dj-logo-small.svg"

    # Tauri's own icon names, and the pixel size each one wants.
    targets = {
        "32x32.png": 32,
        "128x128.png": 128,
        "128x128@2x.png": 256,
        "Square30x30Logo.png": 30,
        "Square44x44Logo.png": 44,
        "Square71x71Logo.png": 71,
        "Square89x89Logo.png": 89,
        "Square107x107Logo.png": 107,
        "Square142x142Logo.png": 142,
        "Square150x150Logo.png": 150,
        "Square284x284Logo.png": 284,
        "Square310x310Logo.png": 310,
        "StoreLogo.png": 50,
    }

    for name, size in targets.items():
        src = small if size < 32 else main
        svg_to_png(src, size, icons / name)
        print(f"  {name}  ({size}px)")

    # The large source the .ico and .icns are cut from.
    svg_to_png(main, 1024, icons / "icon.png")
    print("  icon.png  (1024px)")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--tauri-icons",
        action="store_true",
        help="also write the Tauri icon set into src-tauri/icons",
    )
    args = ap.parse_args()

    if not (FINAL / "zuno-dj-logo.svg").exists():
        raise SystemExit("run gen_production.py first")

    print("PNG exports:")
    export_pngs()

    if args.tauri_icons:
        print("\nTauri icons:")
        export_tauri_icons()


if __name__ == "__main__":
    main()
