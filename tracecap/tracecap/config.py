"""Configuration + path resolution for tracecap.

All knobs come from the environment so the same hook command works everywhere.
Defaults are tuned for TRUE VERBATIM capture: no truncation, no redaction.
"""

from __future__ import annotations

import os
import pathlib

DEFAULT_CLAUDE_HOME = "~/.claude"
DEFAULT_TRACE_DIR = "~/.tracecap-traces"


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


def _expand_home_path(raw: str) -> pathlib.Path:
    """Expand ``~`` only when materializing a concrete filesystem path."""
    return pathlib.Path(os.path.expanduser(raw))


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

        # Preserve ``~`` in the canonical config value until we actually need
        # a concrete path. Otherwise machine-local expansion can leak into
        # saved config or cross-platform artifacts.
        self.claude_home_raw = env.get("CLAUDE_HOME") or DEFAULT_CLAUDE_HOME
        self.trace_dir_raw = env.get("TRACE_DIR") or DEFAULT_TRACE_DIR

    @property
    def claude_home(self) -> pathlib.Path:
        return _expand_home_path(self.claude_home_raw)

    @property
    def trace_dir(self) -> pathlib.Path:
        return _expand_home_path(self.trace_dir_raw)

    def session_dir(self, session_id: str | None) -> pathlib.Path:
        """Sink directory for a given session id."""
        return self.trace_dir / (session_id or "unknown-session")
