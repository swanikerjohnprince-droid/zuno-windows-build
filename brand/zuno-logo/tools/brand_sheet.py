"""
Build the Zuno DJ brand sheet: the final logo at every size it ships at,
beside the Zen reference it is based on and the ghost logo it replaces.

Usage:
    python brand_sheet.py
"""
from __future__ import annotations

import pathlib
import shutil
import subprocess
import sys

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

ROOT = pathlib.Path(__file__).resolve().parent.parent
FINAL = ROOT / "final"
PNG = FINAL / "png"
CONCEPTS = ROOT / "concepts"
REFERENCE = ROOT / "reference"
REPO = ROOT.parent.parent

CHROME_CANDIDATES = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]

CSS = """
body{background:#14121a;color:#e8e6f0;font:14px system-ui,-apple-system,Segoe UI,sans-serif;
     margin:0;padding:36px}
h1{font-size:26px;font-weight:650;margin:0 0 4px;letter-spacing:-.01em}
p.lede{opacity:.62;margin:0 0 30px;font-size:14px;max-width:70ch;line-height:1.5}
h2{font-size:12px;opacity:.42;text-transform:uppercase;letter-spacing:.14em;
   margin:34px 0 14px}
.row{display:flex;gap:22px;align-items:flex-end;flex-wrap:wrap}
.cell{text-align:center}
.cell small{display:block;margin-top:8px;opacity:.5;font-size:12px;letter-spacing:.02em}
.tile{background:#0b0a10;padding:18px;border-radius:18px}
.tile.light{background:#f4f3f7}
.tile.light small{color:#333}
.note{opacity:.5;font-size:12.5px;line-height:1.6;max-width:78ch}
.swatch{display:flex;gap:0;border-radius:12px;overflow:hidden;margin-top:10px}
.swatch div{height:56px;flex:1}
.code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;opacity:.6}
"""


def find_chrome() -> str:
    for p in CHROME_CANDIDATES:
        if pathlib.Path(p).exists():
            return p
    found = shutil.which("chrome") or shutil.which("msedge") or shutil.which("chromium")
    if not found:
        raise SystemExit("no Chrome/Edge found")
    return found


def rel(path: pathlib.Path) -> str:
    return path.resolve().as_posix()


def main() -> None:
    chrome = find_chrome()
    html_path = FINAL / "brand-sheet.html"
    out_png = FINAL / "zuno-dj-brand-sheet.png"

    def tile(src: pathlib.Path, size: int, label: str, light: bool = False) -> str:
        cls = "tile light" if light else "tile"
        return (
            f'<div class="cell"><div class="{cls}">'
            f'<img src="file:///{rel(src)}" width="{size}" height="{size}">'
            f"</div><small>{label}</small></div>"
        )

    # the final logo at every size it ships at
    sizes = [256, 128, 64, 48, 32, 16]
    size_cells = "".join(
        tile(PNG / f"zuno-dj-logo-{px}.png", px, f"{px}px") for px in sizes
    )

    # the mark without its badge, on the app's dark surface
    mark_cell = tile(PNG / "zuno-dj-mark-512.png", 200, "mark (no badge)")

    # the references
    zen_cell = tile(REFERENCE / "zen-ref.png", 200, "Zen reference")
    ghost = REPO / "assets" / "img" / "Logo.png"
    ghost_cell = tile(ghost, 200, "current Zuno logo")

    html = f"""<!doctype html><meta charset="utf-8"><style>{CSS}</style>
<h1>Zuno DJ</h1>
<p class="lede">Zen's mark - a rounded-square badge, three concentric ring
outlines of increasing weight, cream ink - with the hollow centre filled in as
a record label and Zuno's own Z cut out of it.</p>

<h2>The mark</h2>
<div class="row">{size_cells}</div>

<h2>Variants</h2>
<div class="row">
  {mark_cell}
  {tile(FINAL / "zuno-dj-logo-mono.svg", 200, "one colour")}
</div>

<h2>Against the references</h2>
<div class="row">{zen_cell}{ghost_cell}</div>

<h2>Palette</h2>
<div class="swatch">
  <div style="background:#FF8A4C"></div>
  <div style="background:#F2557A"></div>
  <div style="background:#D91BE8"></div>
  <div style="background:#2A1AE8"></div>
  <div style="background:#F2F0E3"></div>
</div>
<p class="note">Badge ramp <span class="code">#FF8A4C -> #F2557A -> #D91BE8 -> #2A1AE8</span>
(Zuno's mascot orange warming into the magenta accent the app theme still carries),
rings and label in <span class="code">#F2F0E3</span>.</p>

<h2>Small sizes</h2>
<p class="note">The Z survives to 32 px. At 24 px and below the letter is noise, so
those sizes ship the plain record label instead - see
<span class="code">zuno-dj-logo-small.svg</span>.</p>
"""
    html_path.write_text(html, encoding="utf-8")

    # the sheet is rendered at a fixed width; the height follows the content
    subprocess.run(
        [
            chrome,
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            f"--screenshot={out_png.resolve().as_posix()}",
            "--window-size=1180,1500",
            html_path.resolve().as_uri(),
        ],
        check=True,
        capture_output=True,
        timeout=120,
    )
    print(f"wrote {out_png}")


if __name__ == "__main__":
    main()
