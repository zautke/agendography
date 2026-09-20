"""Normalized event envelope + serialization.

The contract: keep a thin, queryable envelope at the top level, but carry the
ENTIRE original payload verbatim under ``raw``. Nothing in ``raw`` is truncated
or redacted unless explicitly enabled via config (opt-in, default off). New hook
keys ride along inside ``raw`` with zero code change — that is what keeps the
record verbatim while still normalized.
"""

from __future__ import annotations

import copy
import datetime
import json
from typing import Any

SCHEMA_VERSION = 1

# Keys whose values are redacted when TRACE_REDACT is enabled.
_REDACT_KEYS = {
    "api_key", "apikey", "token", "secret", "password", "authorization",
    "access_token", "refresh_token", "client_secret",
}


def now_iso() -> str:
    """UTC ISO-8601 timestamp with microseconds."""
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def iso_from_epoch(ts: float) -> str:
    return datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).isoformat()


def _transform(obj: Any, redact: bool, cap: int) -> Any:
    """Recursively apply opt-in redaction/truncation. Pure (returns new objects)."""
    if isinstance(obj, str):
        if cap > 0 and len(obj.encode("utf-8")) > cap:
            return obj.encode("utf-8")[:cap].decode("utf-8", "ignore") + f"...(truncated {len(obj)} chars)"
        return obj
    if isinstance(obj, list):
        return [_transform(x, redact, cap) for x in obj]
    if isinstance(obj, dict):
        out: dict[str, Any] = {}
        for k, v in obj.items():
            if redact and str(k).lower() in _REDACT_KEYS:
                out[k] = "[REDACTED]"
            else:
                out[k] = _transform(v, redact, cap)
        return out
    return obj


def _maybe_transform(raw: Any, cfg) -> Any:
    """Return raw unchanged for true verbatim, else a transformed deep copy."""
    if cfg is None or (not cfg.redact and cfg.max_payload <= 0):
        return raw
    return _transform(copy.deepcopy(raw), cfg.redact, cfg.max_payload)


def build_hook_envelope(payload: dict, seq: int, cfg=None, ts: str | None = None) -> dict:
    """Envelope for a live hook firing. ``raw`` is the full hook payload."""
    return {
        "v": SCHEMA_VERSION,
        "ts": ts or now_iso(),
        "seq": seq,
        "session_id": payload.get("session_id"),
        "event": payload.get("hook_event_name"),
        "cwd": payload.get("cwd"),
        "permission_mode": payload.get("permission_mode"),
        "tool_name": payload.get("tool_name"),
        "transcript_path": payload.get("transcript_path"),
        "source": "hook",
        "raw": _maybe_transform(payload, cfg),
    }


def build_tail_envelope(
    line_obj: Any,
    session_id: str | None,
    tail_source: str,
    tail_lineno: int,
    seq: int,
    cfg=None,
    ts: str | None = None,
    agent_id: str | None = None,
    spawn_depth: int = 0,
    parent_tool_use_id: str | None = None,
) -> dict:
    """Envelope for a line lifted verbatim from a transcript / sidechain file.

    ``agent_id``/``spawn_depth``/``parent_tool_use_id`` stamp subagent lineage
    (parity with the legacy sink's ``source.agent_id`` etc.): the root session
    source passes ``agent_id=None, spawn_depth=0`` (matching legacy's own
    root-session convention); a subagent sidechain source passes the id derived
    from its filename plus ``spawnDepth``/``toolUseId`` read from its
    ``.meta.json`` sidecar (see discover.agent_id_from / read_agent_meta).
    """
    event = None
    tool_name = None
    if isinstance(line_obj, dict):
        event = line_obj.get("type")
        msg = line_obj.get("message")
        if isinstance(msg, dict):
            content = msg.get("content")
            if isinstance(content, list):
                for block in content:
                    if isinstance(block, dict) and block.get("type") == "tool_use":
                        tool_name = block.get("name")
                        break
    return {
        "v": SCHEMA_VERSION,
        "ts": ts or now_iso(),
        "seq": seq,
        "session_id": session_id,
        "event": event,
        "tool_name": tool_name,
        "source": "tail",
        "tail_source": tail_source,
        "tail_lineno": tail_lineno,
        "agent_id": agent_id,
        "spawn_depth": spawn_depth,
        "parent_tool_use_id": parent_tool_use_id,
        "raw": _maybe_transform(line_obj, cfg),
    }


def build_marker(event: str, session_id: str | None, seq: int, raw: dict, ts: str | None = None) -> dict:
    """Envelope for an internal tracecap marker (e.g. rewrite detection)."""
    return {
        "v": SCHEMA_VERSION,
        "ts": ts or now_iso(),
        "seq": seq,
        "session_id": session_id,
        "event": event,
        "source": "tracecap",
        "raw": raw,
    }


def serialize(env: dict) -> str:
    """One physical JSONL line (compact, UTF-8 preserved)."""
    return json.dumps(env, ensure_ascii=False, separators=(",", ":")) + "\n"
