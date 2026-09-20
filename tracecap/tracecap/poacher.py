"""SessionEnd full sweep + PreCompact pre-snapshot.

Copies the complete on-disk surface of a session into ``<sink>/raw/`` verbatim,
then writes ``manifest.json`` (the "session complete" sentinel) with per-file
sha256. Copies are ordered smallest-but-most-valuable first (transcript,
sidechains, tool-results) so a sweep truncated by container teardown still
yields the core record. Failures are recorded, never fatal.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import pathlib
import shutil

from . import discover, schema


def _sha256(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def precompact_snapshot(sink, payload: dict, cfg) -> None:
    """Copy the current transcript before the harness rewrites it on compaction."""
    tp = discover.transcript_path(payload, cfg)
    if tp is None or not tp.exists():
        return
    dest_dir = sink.dir / "raw" / "precompact"
    dest_dir.mkdir(parents=True, exist_ok=True)
    stamp = schema.now_iso().replace(":", "").replace("-", "")
    with contextlib.suppress(OSError):
        shutil.copy2(str(tp), str(dest_dir / f"{stamp}-transcript.jsonl"))


def _glob_files(d: pathlib.Path):
    if not d.is_dir():
        return []
    return [f for f in sorted(d.glob("*")) if f.is_file()]


def _build_plan(payload: dict, cfg, raw: pathlib.Path):
    """List of (src, dst, size_capped) ordered by value."""
    plan: list[tuple[pathlib.Path, pathlib.Path, bool]] = []
    home = cfg.claude_home
    sid = payload.get("session_id") or ""

    tp = discover.transcript_path(payload, cfg)
    if tp is not None and tp.exists():
        plan.append((tp, raw / "transcript.jsonl", False))

    adir = discover.artifact_dir(payload, cfg)
    if adir is not None:
        for f in _glob_files(adir / "subagents"):
            plan.append((f, raw / "subagents" / f.name, False))
        for f in _glob_files(adir / "tool-results"):
            plan.append((f, raw / "tool-results" / f.name, False))

    tip = discover.ccr_tip_path(payload, cfg)
    if tip is not None and tip.exists():
        plan.append((tip, raw / "ccr-tip.json", False))

    for f in _glob_files(home / "plans"):
        plan.append((f, raw / "plans" / f.name, False))
    for f in _glob_files(home / "sessions"):
        plan.append((f, raw / "sessions" / f.name, False))

    senv = home / "session-env" / sid
    if senv.is_dir():
        for f in sorted(senv.rglob("*")):
            if f.is_file():
                plan.append((f, raw / "session-env" / f.relative_to(senv), False))

    if cfg.poach_snapshots:
        for f in _glob_files(home / "shell-snapshots"):
            plan.append((f, raw / "shell-snapshots" / f.name, True))
    for f in _glob_files(home / "backups"):
        plan.append((f, raw / "backups" / f.name, True))

    cm = home / "CLAUDE.md"
    if cm.exists():
        plan.append((cm.resolve() if cm.is_symlink() else cm, raw / "CLAUDE.md", False))

    return plan


def _session_meta(cfg, session_id: str | None) -> dict:
    if not session_id:
        return {}
    sdir = cfg.claude_home / "sessions"
    if not sdir.is_dir():
        return {}
    for f in sorted(sdir.glob("*.json")):
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if d.get("sessionId") == session_id:
            return d
    return {}


def sweep(sink, payload: dict, cfg) -> dict:
    """Copy everything, write manifest.json, return the manifest dict."""
    raw = sink.dir / "raw"
    raw.mkdir(parents=True, exist_ok=True)

    files: list[dict] = []
    errors: list[dict] = []
    counts = {"subagents": 0, "tool_results": 0}

    for src, dst, capped in _build_plan(payload, cfg, raw):
        try:
            st = src.stat()
            if capped and cfg.snapshot_max_bytes and st.st_size > cfg.snapshot_max_bytes:
                files.append({
                    "sink": str(dst.relative_to(sink.dir)), "src": str(src),
                    "bytes": st.st_size, "status": "skipped_too_large",
                })
                continue
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(str(src), str(dst))  # copies content (hardlink/symlink safe)
            # Forward-slash-normalize: manifest.json is consumed by the Node.js
            # adapter and diffed against the legacy sink's own as_posix() keys
            # (trace-capture/lib/artifacts.py:68) — native '\' on Windows would
            # break both consumers.
            rel = dst.relative_to(sink.dir).as_posix()
            files.append({
                "sink": rel, "src": str(src), "bytes": st.st_size,
                "sha256": _sha256(dst), "mtime": schema.iso_from_epoch(st.st_mtime),
                "status": "ok",
            })
            if rel.startswith("raw/subagents/") and rel.endswith(".jsonl"):
                counts["subagents"] += 1
            elif rel.startswith("raw/tool-results/"):
                counts["tool_results"] += 1
        except Exception as exc:  # noqa: BLE001 - never fail a sweep
            errors.append({"src": str(src), "error": repr(exc)})

    # Fold in any spilled lines so the event count is complete.
    with contextlib.suppress(Exception):
        sink.merge_spills()
    try:
        with open(sink.events_path, "rb") as f:
            counts["events"] = sum(1 for _ in f)
    except OSError:
        counts["events"] = 0

    meta = _session_meta(cfg, payload.get("session_id"))
    manifest = {
        "v": schema.SCHEMA_VERSION,
        "session_id": payload.get("session_id"),
        "claude_code_version": meta.get("version"),
        "entrypoint": meta.get("entrypoint"),
        "pid": meta.get("pid"),
        "captured_at": schema.now_iso(),
        "session_end_reason": payload.get("reason"),
        "cwd": payload.get("cwd"),
        "counts": counts,
        "files": files,
        "errors": errors,
    }

    tmp = sink.dir / "manifest.json.tmp"
    tmp.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(str(tmp), str(sink.dir / "manifest.json"))
    return manifest
