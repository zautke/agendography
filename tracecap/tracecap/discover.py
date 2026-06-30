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

import os
import pathlib


def encode_cwd(cwd: str) -> str:
    """Claude encodes the project dir by replacing path separators with '-'."""
    return cwd.replace(os.sep, "-")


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
