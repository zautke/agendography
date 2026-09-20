"""Configuration + path resolution for tracecap.

All knobs come from the environment so the same hook command works everywhere.
Defaults are tuned for TRUE VERBATIM capture: no truncation, no redaction.
"""

from __future__ import annotations

import os
import pathlib


def _bool(env: dict, name: str, default: bool) -> bool:
    v = env.get(name)
    if v is None:
        return default
    return v.strip().lower() not in ("0", "false", "no", "off", "")


def _int(env: dict, name: str, default: int) -> int:
    v = env.get(name)
    if v is None or not v.strip():
        return default
    try:
        return int(v.strip())
    except ValueError:
        return default


def _user_home(env: dict) -> pathlib.Path:
    root = env.get("CLAUDE_HOME") or env.get("USER_PATH") or env.get("USER_DIR") or "~"
    return pathlib.Path(os.path.expanduser(root))


class Config:
    """Resolved runtime configuration (read once per hook invocation)."""

    def __init__(self, env: dict | None = None) -> None:
        env = dict(os.environ if env is None else env)

        self.enable = _bool(env, "TRACE_ENABLE", True)
        # Verbatim by default: redaction and truncation are opt-in.
        self.redact = _bool(env, "TRACE_REDACT", False)
        self.max_payload = _int(env, "TRACE_MAX_PAYLOAD", 0)  # 0 == unlimited
        self.poach_snapshots = _bool(env, "TRACE_POACH_SNAPSHOTS", True)
        self.snapshot_max_bytes = _int(env, "TRACE_SNAPSHOT_MAX_BYTES", 5 * 1024 * 1024)
        self.hashchain = _bool(env, "TRACE_HASHCHAIN", False)
        self.otel = _bool(env, "TRACE_OTEL", False)

        self.claude_home = _user_home(env)
        trace_dir = env.get("TRACE_DIR") or str(self.claude_home / "traces")
        self.trace_dir = pathlib.Path(os.path.expanduser(trace_dir))

    def session_dir(self, session_id: str | None) -> pathlib.Path:
        """Sink directory for a given session id."""
        return self.trace_dir / (session_id or "unknown-session")
