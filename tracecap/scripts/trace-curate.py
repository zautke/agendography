#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# ///
"""Keep the most signal-rich trace sessions in a sink; move the rest to cold storage.

A session's signal score rewards breadth and depth of agent work, on a log scale so one
huge session cannot win on size alone:
  3.0 x distinct tools      2.0 x tool calls       2.0 x user prompts
  1.5 x subagents           1.0 x distinct events  1.0 x assistant turns
  0.5 x active minutes      +1 when both hook and transcript-tail planes were captured

Sessions written within --hot-hours are never moved (they may still be live). Every run
writes a JSON manifest to the archive (score, metrics, kept/moved) for audit and restore:
moving a directory back into the sink restores it. Dry run unless --apply is given.
"""
import argparse
import json
import math
import os
import re
import shutil
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

FIELD = {k: re.compile(rf'"{k}":"([^"]*)"') for k in ("ts", "event", "tool_name", "source")}
ENVELOPE_MAX = 65536  # bound when a line has no "raw" payload key


def envelope(line: str) -> str:
    """The v1 envelope: every field before the (large) "raw" payload, however long cwd/paths are."""
    end = line.find('"raw":')
    return line[: end if end != -1 else ENVELOPE_MAX]


def Usage() -> str:
    return ("Usage: trace-curate.py -s|--sink DIR -a|--archive DIR [-k|--keep 50] "
            "[-H|--hot-hours 6] [-p|--apply] [-q|--quiet]")


def measure(session: Path) -> dict:
    tools, events, sources = set(), set(), set()
    m = {"tool_calls": 0, "prompts": 0, "subagents": 0, "assistant": 0, "first": "", "last": ""}
    for f in session.rglob("events.jsonl"):
        try:
            fh = f.open("r", encoding="utf-8", errors="replace")
        except FileNotFoundError:  # removed between listing and open
            continue
        with fh:
            for line in fh:
                head = envelope(line)
                ev = FIELD["event"].search(head)
                if not ev:
                    continue
                ev = ev.group(1)
                events.add(ev)
                if (t := FIELD["tool_name"].search(head)) and t.group(1):
                    tools.add(t.group(1))
                if (s := FIELD["source"].search(head)):
                    sources.add(s.group(1))
                if (ts := FIELD["ts"].search(head)):
                    m["first"] = m["first"] or ts.group(1)
                    m["last"] = ts.group(1)
                m["tool_calls"] += ev == "PostToolUse"
                m["prompts"] += ev == "UserPromptSubmit"
                m["subagents"] += ev == "SubagentStart"
                m["assistant"] += ev == "assistant"
    m.update(tools=len(tools), events=len(events), both_planes=sources >= {"hook", "tail"})
    try:
        span = datetime.fromisoformat(m["last"]) - datetime.fromisoformat(m["first"])
        m["minutes"] = max(span.total_seconds() / 60, 0)
    except ValueError:
        m["minutes"] = 0
    return m


def score(m: dict) -> float:
    lg = math.log1p
    return round(3 * lg(m["tools"]) + 2 * lg(m["tool_calls"]) + 2 * lg(m["prompts"])
                 + 1.5 * lg(m["subagents"]) + lg(m["events"]) + lg(m["assistant"])
                 + 0.5 * lg(m["minutes"]) + (1 if m["both_planes"] else 0), 3)


def newest_mtime(d: Path) -> float:
    """Newest file mtime under d. Live capture renames temp files mid-scan: skip ones that vanish."""
    newest = 0.0
    for p in d.rglob("*"):
        try:
            if p.is_file():
                newest = max(newest, p.stat().st_mtime)
        except FileNotFoundError:
            continue
    try:
        return newest or d.stat().st_mtime
    except FileNotFoundError:
        return newest


def main() -> int:
    ap = argparse.ArgumentParser(usage=Usage(), add_help=False)
    ap.add_argument("-s", "--sink", type=Path)
    ap.add_argument("-a", "--archive", type=Path)
    ap.add_argument("-k", "--keep", type=int, default=50)
    ap.add_argument("-H", "--hot-hours", type=float, default=6)
    ap.add_argument("-p", "--apply", action="store_true")
    ap.add_argument("-q", "--quiet", action="store_true")
    ap.add_argument("-h", "--help", action="store_true")
    a = ap.parse_args()
    if a.help or not a.sink or not a.archive:
        print(Usage())
        return 0 if a.help else 2
    if not a.sink.is_dir():
        print(f"sink not found: {a.sink}", file=sys.stderr)
        return 2
    sink, archive = a.sink.resolve(), a.archive.resolve()
    if sink == archive or archive.is_relative_to(sink) or sink.is_relative_to(archive):
        print("sink and archive must not overlap (an archive inside the sink is ranked as a session)",
              file=sys.stderr)
        return 2

    hot_cut = time.time() - a.hot_hours * 3600
    rows = []
    for d in sorted(p for p in a.sink.iterdir() if p.is_dir()):
        m = measure(d)
        rows.append({"session": d.name, "score": score(m), "hot": newest_mtime(d) >= hot_cut, **m})
    rows.sort(key=lambda r: r["score"], reverse=True)
    for i, r in enumerate(rows):
        r["rank"] = i + 1
        r["action"] = "keep" if r["hot"] or i < a.keep else "move"

    moving = [r for r in rows if r["action"] == "move"]
    print(f"sessions {len(rows)}  keep {len(rows) - len(moving)} "
          f"(top {min(a.keep, len(rows))} + hot {sum(r['hot'] and r['rank'] > a.keep for r in rows)})  "
          f"move {len(moving)}  {'APPLY' if a.apply else 'dry run'}")
    if not a.quiet:
        for r in rows[: min(a.keep, 15)]:
            print(f"  #{r['rank']:<3} {r['score']:7.2f}  tools {r['tools']:<3} calls {r['tool_calls']:<5} "
                  f"prompts {r['prompts']:<4} subagents {r['subagents']:<3} {r['session']}")
    if not a.apply:
        return 0

    a.archive.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
    manifest = a.archive / f"_manifest-{stamp}-{os.getpid()}.json"  # one per run, never overwritten
    for r in moving:  # action becomes the outcome: moved | kept-hot | skipped-collision | failed
        src, dst = a.sink / r["session"], a.archive / r["session"]
        if newest_mtime(src) >= time.time() - a.hot_hours * 3600:
            r["action"] = "kept-hot"  # resumed while the sink was being ranked: live again
        elif dst.exists():  # archived before; a directory-target move would nest it inside
            r["action"] = "skipped-collision"
            print(f"  skipped {r['session']}: already in archive, reconcile by hand", file=sys.stderr)
        else:
            try:
                shutil.move(str(src), str(dst))
                r["action"] = "moved"
            except OSError as e:  # one locked session must not stop the rest
                r["action"], r["error"] = "failed", str(e)
                print(f"  move failed {r['session']}: {e}", file=sys.stderr)
    with manifest.open("x", encoding="utf-8") as fh:  # exclusive create: fail rather than overwrite
        json.dump({"sink": str(a.sink), "keep": a.keep, "hot_hours": a.hot_hours, "sessions": rows}, fh, indent=1)
    n = {k: sum(r["action"] == k for r in moving) for k in ("moved", "kept-hot", "skipped-collision", "failed")}
    print(f"moved {n['moved']}, kept (became hot) {n['kept-hot']}, collisions {n['skipped-collision']}, "
          f"failed {n['failed']}, manifest {manifest}")
    return 1 if n["skipped-collision"] or n["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
