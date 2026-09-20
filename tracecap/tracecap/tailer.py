"""Incremental, idempotent byte-tailer for the live transcript + sidechains.

Hook-driven (no daemon): every transcript-advancing hook firing pulls only the
bytes appended since the last recorded offset. Correctness rules:

  * Hold back the trailing partial line (a transcript is appended to mid-write);
    advance the offset only past complete, newline-terminated lines.
  * Detect rewrite/compaction (inode change, or size < last offset): reset to 0
    and emit a ``trace.rewrite_detected`` marker. Already-shipped lines are kept.
  * Tolerate the known hook/transcript flush race (#15813): a line not yet on
    disk this firing is simply picked up on the next firing — nothing is lost.

Must be called with the sink lock held (it mutates ``state`` and appends).
"""

from __future__ import annotations

import os
import pathlib

from . import discover, schema


def pull_all(sink, state: dict, payload: dict, cfg) -> int:
    """Pull every followed source. Returns the number of lines shipped."""
    shipped = 0
    for relkey, path in discover.tail_sources(payload, cfg):
        shipped += _pull_source(sink, state, relkey, str(path), payload, cfg)
    return shipped


def _pull_source(sink, state: dict, relkey: str, path: str, payload: dict, cfg) -> int:
    try:
        st = os.stat(path)
    except OSError:
        return 0

    sources = state.setdefault("sources", {})
    prev = sources.get(relkey)
    offset = 0
    lineno = 0
    agent_id = None
    spawn_depth = 0
    parent_tool_use_id = None

    if prev is not None:
        offset = int(prev.get("offset", 0))
        lineno = int(prev.get("lineno", 0))
        agent_id = prev.get("agent_id")
        spawn_depth = prev.get("spawn_depth", 0)
        parent_tool_use_id = prev.get("parent_tool_use_id")
        rewritten = st.st_ino != prev.get("inode") or st.st_size < offset
        if rewritten:
            state["seq"] = state.get("seq", 0) + 1
            marker = schema.build_marker(
                "trace.rewrite_detected",
                payload.get("session_id"),
                state["seq"],
                {
                    "tail_source": relkey,
                    "reason": "inode_or_size_change",
                    "old": prev,
                    "new": {"inode": st.st_ino, "size": st.st_size},
                },
            )
            sink.append(schema.serialize(marker))
            offset = 0
            lineno = 0
        elif st.st_size == offset:
            return 0

    if agent_id is None and relkey.startswith("subagents/"):
        # First time this source is pulled: derive agent_id from the sidechain
        # filename and read its .meta.json sidecar once (cached in `state`
        # thereafter, never re-read per line — see architecture.md §3 item 1).
        p = pathlib.Path(path)
        agent_id = discover.agent_id_from(p)
        meta = discover.read_agent_meta(p)
        spawn_depth = int(meta.get("spawnDepth", 1) or 1)
        parent_tool_use_id = meta.get("toolUseId")

    try:
        with open(path, "rb") as f:
            f.seek(offset)
            data = f.read()
    except OSError:
        return 0

    lineage = {"agent_id": agent_id, "spawn_depth": spawn_depth, "parent_tool_use_id": parent_tool_use_id}

    if not data:
        sources[relkey] = {"offset": offset, "inode": st.st_ino, "size": st.st_size, "lineno": lineno, **lineage}
        return 0

    last_nl = data.rfind(b"\n")
    if last_nl == -1:
        # Only a partial line so far — do not advance.
        sources[relkey] = {"offset": offset, "inode": st.st_ino, "size": st.st_size, "lineno": lineno, **lineage}
        return 0

    complete = data[: last_nl + 1]
    consumed = len(complete)

    import json

    buf = []
    n = lineno
    for raw_line in complete.split(b"\n"):
        if not raw_line:
            continue
        n += 1
        text = raw_line.decode("utf-8", "replace")
        try:
            obj = json.loads(text)
        except ValueError:
            obj = {"raw_text": text}
        state["seq"] = state.get("seq", 0) + 1
        env = schema.build_tail_envelope(
            obj, payload.get("session_id"), relkey, n, state["seq"], cfg,
            agent_id=agent_id, spawn_depth=spawn_depth, parent_tool_use_id=parent_tool_use_id,
        )
        buf.append(schema.serialize(env))

    if buf:
        sink.append("".join(buf))

    sources[relkey] = {
        "offset": offset + consumed,
        "inode": st.st_ino,
        "size": st.st_size,
        "lineno": n,
        **lineage,
    }
    return len(buf)
