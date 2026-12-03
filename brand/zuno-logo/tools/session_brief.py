"""
Print the first user messages from a saved Claude Code session transcript.

Used to recover the brief for work that was started in an earlier session and
resumed later - the transcript on disk is the only durable record of what was
actually asked for.

Usage:
    python session_brief.py <session-id> [more-session-ids...]
"""
from __future__ import annotations

import json
import pathlib
import sys

PROJECTS = pathlib.Path.home() / ".claude" / "projects"


def messages(session_id: str) -> list[dict]:
    hits = list(PROJECTS.glob(f"*/{session_id}.jsonl"))
    if not hits:
        return []
    out: list[dict] = []
    with hits[0].open(encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            if rec.get("type") != "user":
                continue
            msg = rec.get("message", {})
            content = msg.get("content")
            if isinstance(content, str):
                text = content
            elif isinstance(content, list):
                text = "\n".join(
                    b.get("text", "")
                    for b in content
                    if isinstance(b, dict) and b.get("type") == "text"
                )
            else:
                continue
            text = text.strip()
            # skip tool results and system reminders
            if not text or text.startswith("<"):
                continue
            out.append({"role": msg.get("role"), "text": text})
    return out


def main() -> None:
    for sid in sys.argv[1:]:
        msgs = messages(sid)
        print(f"===== {sid} ({len(msgs)} user messages) =====")
        for i, m in enumerate(msgs[:6], 1):
            body = m["text"]
            print(f"\n--- [{i}] {m['role']} ---\n{body[:2000]}")


if __name__ == "__main__":
    main()
