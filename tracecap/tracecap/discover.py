"""Locate the harness-persisted files for a session.

The main transcript path comes straight from the hook payload
(``transcript_path``) and is authoritative; everything else is derived from it:

    <projects>/<enc-cwd>/<sid>.jsonl                 main transcript
    <projects>/<enc-cwd>/<sid>/subagents/agent-*.jsonl   sub-agent sidechains
    <projects>/<enc-cwd>/<sid>/subagents/agent-*.meta.json   join keys
    <projects>/<enc-cwd>/<sid>/tool-results/*.txt    large tool-output spills
    <projects>/<enc-cwd>/<sid>.ccr-tip.json          CCR high-water cursor
"""

from __future__ import annotations

import json
import os
import pathlib
import re

_NON_SLUG = re.compile(r"[^A-Za-z0-9_-]")


def encode_cwd(cwd: str) -> str:
    """Claude encodes the project dir by collapsing every non-slug char to '-'.

    Empirically verified against real ``~/.claude/projects`` directory names:
    both path separators (``\\``/``/``) AND other punctuation (drive-letter
    ``:``, leading ``.``) are collapsed, e.g. ``C:\\Users\\me\\.agents`` ->
    ``C--Users-me--agents``. A plain ``os.sep``-only replace under-collapses
    on Windows (leaves ``:`` and ``.`` untouched).
    """
    return _NON_SLUG.sub("-", cwd)


def transcript_path(payload: dict, cfg) -> pathlib.Path | None:
    tp = payload.get("transcript_path")
    if tp:
        p = pathlib.Path(tp)
        if p.exists():
            return p
    sid = payload.get("session_id")
    cwd = payload.get("cwd") or os.getcwd()
    if sid:
        cand = cfg.claude_home / "projects" / encode_cwd(cwd) / f"{sid}.jsonl"
        if cand.exists():
            return cand
    return pathlib.Path(tp) if tp else None


def artifact_dir(payload: dict, cfg) -> pathlib.Path | None:
    """The ``<projects>/<enc-cwd>/<sid>/`` dir holding subagents/ and tool-results/."""
    tp = transcript_path(payload, cfg)
    if tp is None:
        return None
    return tp.parent / tp.stem


def ccr_tip_path(payload: dict, cfg) -> pathlib.Path | None:
    tp = transcript_path(payload, cfg)
    if tp is None:
        return None
    return tp.parent / f"{tp.stem}.ccr-tip.json"


def agent_id_from(path: pathlib.Path) -> str:
    """``agent-<id>.jsonl`` -> ``<id>`` (mirrors legacy watchset._agent_id_from)."""
    stem = path.stem
    return stem[len("agent-"):] if stem.startswith("agent-") else stem


def read_agent_meta(jsonl_path: pathlib.Path) -> dict:
    """Read the ``agent-<id>.meta.json`` sidecar Claude Code writes alongside
    every sidechain file. Returns ``{}`` if missing/unreadable (tolerant, never
    raises -- lineage is best-effort, not required for capture to proceed)."""
    meta_path = jsonl_path.with_name(jsonl_path.stem + ".meta.json")
    try:
        data = json.loads(meta_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def tail_sources(payload: dict, cfg) -> list[tuple[str, pathlib.Path]]:
    """(sink-relative key, absolute path) for every file the tailer follows."""
    out: list[tuple[str, pathlib.Path]] = []
    tp = transcript_path(payload, cfg)
    if tp is not None and tp.exists():
        out.append(("transcript.jsonl", tp))
    adir = artifact_dir(payload, cfg)
    if adir is not None:
        subdir = adir / "subagents"
        if subdir.is_dir():
            for f in sorted(subdir.glob("agent-*.jsonl")):
                out.append((f"subagents/{f.name}", f))
    return out
