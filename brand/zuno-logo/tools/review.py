"""
Chunked multi-image reviewer for the local inference gateway.

The gateway at ANTHROPIC_BASE_URL (http://127.0.0.1:8082) proxies to an NVIDIA
NIM upstream that rejects any request carrying more than 8 image parts:

    {"message":"At most 8 image(s) may be provided in one prompt",
     "type":"invalid_request_error","code":400}

The cap is server side, so no prompt, header or client flag lifts it. The only
way through is to never put more than 8 images in one request.

This tool does exactly that:

  1. split the image list into batches of at most --limit (default 8)
  2. send each batch as one Anthropic /v1/messages request
  3. ask the model for a per-image answer, tagged with the image name
  4. send the per-batch answers back as text for a final synthesis

Every individual request stays under the cap, so N images cost ceil(N/8)
requests and still come back as one answer.

Usage:
    python review.py --images "concepts/*.svg" --prompt "Which reads best as a Z?"
    python review.py --images a.png b.png --prompt "..." --limit 8 --json report.json
    python review.py --images "*.png" --prompt "..." --no-synthesize

SVG inputs are rasterised to PNG first (Chrome headless) so they can be sent as
image parts.
"""
from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request

# Windows consoles default to cp1252 and blow up on typographic characters
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

DEFAULT_BASE_URL = os.environ.get("ANTHROPIC_BASE_URL", "http://127.0.0.1:8082")
DEFAULT_MODEL = "claude-fable-5"
DEFAULT_LIMIT = 8

CHROME_CANDIDATES = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]


# ------------------------------------------------------------------ helpers
def find_chrome() -> str | None:
    for p in CHROME_CANDIDATES:
        if os.path.exists(p):
            return p
    return shutil.which("chrome") or shutil.which("msedge") or shutil.which("chromium")


def svg_to_png(svg_path: pathlib.Path, size: int = 512) -> pathlib.Path:
    """Rasterise an SVG with headless Chrome (skia renders SVG properly)."""
    chrome = find_chrome()
    if not chrome:
        raise RuntimeError("no Chrome/Edge found to rasterise SVG")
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
            timeout=60,
        )
        dest = svg_path.with_suffix(".png")
        shutil.copyfile(out, dest)
        return dest


def encode_image(path: pathlib.Path) -> tuple[str, str]:
    """-> (media_type, base64 payload) for an Anthropic image content block."""
    if path.suffix.lower() == ".svg":
        path = svg_to_png(path)
    media_type = mimetypes.guess_type(path.name)[0] or "image/png"
    if media_type == "image/jpeg":
        media_type = "image/jpeg"
    else:
        media_type = "image/png"
    return media_type, base64.b64encode(path.read_bytes()).decode("ascii")


def call_gateway(
    base_url: str,
    model: str,
    content: list[dict],
    max_tokens: int = 4000,
    system: str | None = None,
    timeout: int = 300,
    thinking_budget: int = 1024,
) -> str:
    """One Anthropic-style /v1/messages request. Returns the text output.

    The gateway's models emit a `thinking` block first. If the token budget is
    too small the answer is spent on thinking and the reply comes back with no
    `text` block, so we retry once with a larger budget and a smaller thinking
    allowance before giving up.
    """
    def _post(budget: int, think: int) -> dict:
        body: dict = {
            "model": model,
            "max_tokens": budget,
            "messages": [{"role": "user", "content": content}],
        }
        if system:
            body["system"] = system
        if think:
            body["thinking"] = {"type": "enabled", "budget_tokens": think}
        req = urllib.request.Request(
            base_url.rstrip("/") + "/v1/messages",
            data=json.dumps(body).encode("utf-8"),
            headers={
                "content-type": "application/json",
                "anthropic-version": "2023-06-01",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            body_text = exc.read().decode("utf-8", "replace")
            raise RuntimeError(f"HTTP {exc.code} from gateway: {body_text[:600]}") from None

    data = _post(max_tokens, thinking_budget)

    text = "".join(
        block.get("text", "")
        for block in data.get("content", [])
        if block.get("type") == "text"
    )
    if not text.strip():
        # the answer was spent on thinking - retry with a bigger budget
        data = _post(max(max_tokens * 3, 8000), min(thinking_budget, 512))
        text = "".join(
            block.get("text", "")
            for block in data.get("content", [])
            if block.get("type") == "text"
        )
    if not text.strip():
        thinking = "".join(
            block.get("thinking", "")
            for block in data.get("content", [])
            if block.get("type") == "thinking"
        )
        raise RuntimeError(
            "gateway returned no text"
            + (f" (thinking: {thinking[:200]})" if thinking else "")
            + f": {json.dumps(data)[:400]}"
        )
    return text


def chunk(items: list, size: int) -> list[list]:
    return [items[i : i + size] for i in range(0, len(items), size)]


def expand(patterns: list[str]) -> list[pathlib.Path]:
    out: list[pathlib.Path] = []
    for pattern in patterns:
        p = pathlib.Path(pattern)
        if p.is_file():
            out.append(p)
            continue
        if any(ch in pattern for ch in "*?["):
            base = p.parent if str(p.parent) != "." else pathlib.Path(".")
            out.extend(sorted(base.glob(p.name)))
            continue
        raise SystemExit(f"no such file: {pattern}")
    seen, uniq = set(), []
    for f in out:
        r = f.resolve()
        if r not in seen:
            seen.add(r)
            uniq.append(f)
    return uniq


# ------------------------------------------------------------------ the work
BATCH_SYSTEM = (
    "You are a precise visual design critic. You will be shown a batch of logo "
    "concept renders, each preceded by its filename. Comment on each image "
    "separately, in filename order. Be specific and concrete about what you "
    "actually see: stroke joins, gaps, optical balance, how the glyph reads at "
    "small sizes, and resemblance to the stated reference. Do not invent "
    "details you cannot see. End with one line: BATCH_SUMMARY: <2 sentences>."
)

SYNTH_SYSTEM = (
    "You are synthesising visual design critiques. You will receive the "
    "per-image notes produced by several reviewers for the SAME set of logo "
    "concepts, each batch covering a different slice of the set. Merge them "
    "into one coherent review: keep every filename, state the strongest "
    "candidates and why, and list concrete fixes for the leaders. Do not "
    "invent observations that are not in the notes."
)


def run(args: argparse.Namespace) -> dict:
    images = expand(args.images)
    if not images:
        raise SystemExit("no images matched")
    limit = max(1, min(args.limit, DEFAULT_LIMIT))
    batches = chunk(images, limit)

    base_url = args.base_url or DEFAULT_BASE_URL
    model = args.model or DEFAULT_MODEL
    report: dict = {
        "model": model,
        "base_url": base_url,
        "cap_per_request": limit,
        "image_count": len(images),
        "request_count": len(batches),
        "batches": [],
    }

    answers: list[str] = []
    for i, batch in enumerate(batches, 1):
        content: list[dict] = []
        for img in batch:
            content.append({"type": "text", "text": f"IMAGE: {img.name}"})
            media_type, data = encode_image(img)
            content.append(
                {
                    "type": "image",
                    "source": {"type": "base64", "media_type": media_type, "data": data},
                }
            )
        content.append(
            {
                "type": "text",
                "text": (
                    f"Review each of the {len(batch)} concept image(s) above. "
                    f"Filename: {args.prompt}"
                ),
            }
        )
        try:
            answer = call_gateway(
                base_url,
                model,
                content,
                max_tokens=args.max_tokens,
                system=BATCH_SYSTEM,
            )
            status = "ok"
        except Exception as exc:  # keep going; report at the end
            answer = f"[batch failed: {exc}]"
            status = f"failed: {exc}"
        answers.append(answer)
        report["batches"].append(
            {
                "index": i,
                "images": [p.name for p in batch],
                "status": status,
                "answer": answer,
            }
        )
        print(f"batch {i}/{len(batches)} -> {status.splitlines()[0][:120]}")

    if args.no_synthesize:
        report["answer"] = "\n\n".join(answers)
        return report

    if len(batches) == 1:
        report["answer"] = answers[0]
        return report

    notes = "\n\n".join(
        f"--- notes for images {', '.join(b['images'])} ---\n{b['answer']}"
        for b in report["batches"]
    )
    try:
        report["answer"] = call_gateway(
            base_url,
            model,
            [{"type": "text", "text": notes + "\n\nProduce the merged review."}],
            max_tokens=args.max_tokens,
            system=SYNTH_SYSTEM,
        )
        report["synthesis"] = "ok"
    except Exception as exc:
        report["answer"] = notes
        report["synthesis"] = f"failed: {exc}"
    return report


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--images", nargs="+", required=True, help="files or globs")
    ap.add_argument("--prompt", required=True, help="what to look at / the brief")
    ap.add_argument("--limit", type=int, default=DEFAULT_LIMIT, help="max images per request")
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--base-url", default=None)
    ap.add_argument("--max-tokens", type=int, default=4000)
    ap.add_argument("--no-synthesize", action="store_true")
    ap.add_argument("--json", dest="json_out", default=None, help="write a JSON report")
    args = ap.parse_args()

    report = run(args)
    print("\n" + "=" * 70 + "\n")
    print(report["answer"])
    if args.json_out:
        pathlib.Path(args.json_out).write_text(
            json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        print(f"\n[report written to {args.json_out}]")


if __name__ == "__main__":
    main()
