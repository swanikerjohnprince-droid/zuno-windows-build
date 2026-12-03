"""
Prove the 8-image cap and prove the chunked reviewer gets around it.

Step 1 sends 9 images in ONE request -> expect the gateway to fail with
"At most 8 image(s) may be provided in one prompt".
Step 2 sends the same 9 images through review.py's chunked path -> expect success.

Run:  python test_cap_bypass.py
"""
from __future__ import annotations

import pathlib
import sys

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from review import DEFAULT_BASE_URL, DEFAULT_MODEL, call_gateway, chunk, encode_image

CONCEPTS = pathlib.Path(__file__).resolve().parent.parent / "concepts"


def pick() -> list[pathlib.Path]:
    names = [
        "z1-plain", "z2-wave", "z3-wave2", "z4-heavier", "z5-light", "z6-nowave",
        "s1-wave24", "s2-wave34", "s3-wave16",
    ]
    return [CONCEPTS / f"{n}.svg" for n in names]


def main() -> None:
    images = pick()
    base_url = DEFAULT_BASE_URL
    model = DEFAULT_MODEL

    print(f"gateway: {base_url}  model: {model}\n")

    # ---- step 1: all 9 in one request (should fail)
    content: list[dict] = []
    for img in images:
        content.append({"type": "text", "text": f"IMAGE: {img.name}"})
        media_type, data = encode_image(img)
        content.append(
            {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": data}}
        )
    content.append({"type": "text", "text": "Describe each."})

    print(f"[1] sending {len(images)} images in ONE request ...")
    try:
        call_gateway(base_url, model, content, max_tokens=1000, thinking_budget=256)
        print("    UNEXPECTED: single 9-image request SUCCEEDED (cap may be gone)")
        one_ok = True
    except RuntimeError as exc:
        one_ok = False
        print(f"    failed as expected: {str(exc)[:220]}")

    # ---- step 2: chunked at 8
    batches = chunk(images, 8)
    print(f"\n[2] chunking {len(images)} images into {len(batches)} batches of <=8 ...")
    ok = True
    for i, batch in enumerate(batches, 1):
        c: list[dict] = []
        for img in batch:
            c.append({"type": "text", "text": f"IMAGE: {img.name}"})
            media_type, data = encode_image(img)
            c.append(
                {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": data}}
            )
        c.append({"type": "text", "text": "Describe each image."})
        try:
            ans = call_gateway(base_url, model, c, max_tokens=3000, thinking_budget=256)
            print(f"    batch {i} ({len(batch)} images): OK - {ans[:90].strip()}")
        except RuntimeError as exc:
            ok = False
            print(f"    batch {i}: FAILED - {str(exc)[:200]}")

    print("\n" + "=" * 60)
    if not one_ok and ok:
        print("RESULT: cap reproduced at 9 images; chunked path handled all 9. BYPASS WORKS.")
    elif ok:
        print("RESULT: chunked path handled all 9 images (single-request test was inconclusive).")
    else:
        print("RESULT: chunked path FAILED - needs fixing.")


if __name__ == "__main__":
    main()
