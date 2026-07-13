#!/usr/bin/env python3
"""Plane 2 — Managed Agents Session Event Stream subscriber.

Subscribes to the supported, stable upstream feed that powers the web/mobile
session view and mirrors it verbatim to ``eventstream.jsonl`` in the same sink.
This is the "tee off the external persistence mechanism" plane: the cursor/dedup
logic mirrors ``.ccr-tip.json`` (whose ``eventId`` is the last accepted event).

It is a STANDALONE script (run it from anywhere with credentials); it does not
run inside the hook path. Stdlib-only (urllib), so no install step.

    GET  /v1/sessions/{id}/events           -> seed seen-id set (history)
    GET  /v1/sessions/{id}/events/stream     -> live SSE tail

Config (env):
    ANTHROPIC_API_KEY            required
    CLAUDE_CODE_SESSION_ID / CLAUDE_CODE_REMOTE_SESSION_ID / TRACE_SESSION_ID
    ANTHROPIC_BASE_URL           default https://api.anthropic.com
    ANTHROPIC_BETA               default managed-agents-2026-04-01
    TRACE_DIR                    sink root (default ~/.claude/traces)

Exits 0 with a clear message (never raises) when key/session are missing, so it
is safe to invoke unconditionally from wrappers.
"""

from __future__ import annotations

import json
import os
import pathlib
import sys
import urllib.error
import urllib.request

DEFAULT_BASE = "https://api.anthropic.com"
DEFAULT_BETA = "managed-agents-2026-04-01"
DEFAULT_TRACE_DIR = "~/.tracecap-traces"


def _user_home(env) -> pathlib.Path:
    return pathlib.Path(env.get("USER_PATH") or os.path.expanduser("~"))


def _session_id(env) -> str | None:
    for k in ("TRACE_SESSION_ID", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_REMOTE_SESSION_ID"):
        v = env.get(k)
        if v:
            return v
    return None


def _sink_dir(env, session_id: str) -> pathlib.Path:
    base = env.get("TRACE_DIR") or DEFAULT_TRACE_DIR
    return pathlib.Path(os.path.expanduser(base)) / session_id


def _headers(env) -> dict:
    return {
        "x-api-key": env["ANTHROPIC_API_KEY"],
        "anthropic-beta": env.get("ANTHROPIC_BETA", DEFAULT_BETA),
        "accept": "text/event-stream",
    }


def _append(path: pathlib.Path, obj: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Sink may hold sensitive verbatim content; keep it private even if Plane 2
    # creates the session dir before Plane 1 does.
    if os.name != "nt":
        try:
            os.chmod(path.parent, 0o700)
        except OSError:
            pass
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")


def seed_history(base: str, session_id: str, env, seen: set, out: pathlib.Path) -> None:
    """Fetch event history once to seed the dedup set (best-effort)."""
    url = f"{base}/v1/sessions/{session_id}/events?beta=true"
    req = urllib.request.Request(url, headers={k: v for k, v in _headers(env).items() if k != "accept"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, ValueError, OSError) as exc:
        print(f"[eventstream] history seed skipped: {exc}", file=sys.stderr)
        return
    for ev in data.get("data", data.get("events", []) or []):
        eid = ev.get("id")
        if eid and eid not in seen:
            seen.add(eid)
            _append(out, {"phase": "history", "event": ev})


def stream(base: str, session_id: str, env, seen: set, out: pathlib.Path) -> int:
    """Live SSE tail. Returns count of new events written."""
    url = f"{base}/v1/sessions/{session_id}/events/stream?beta=true"
    req = urllib.request.Request(url, headers=_headers(env))
    written = 0
    try:
        with urllib.request.urlopen(req, timeout=None) as resp:
            buf: list[str] = []
            for raw in resp:
                # SSE line terminators may be LF, CR, or CRLF — strip all so a
                # trailing \r can't break blank-line boundary detection.
                line = raw.decode("utf-8", "replace").rstrip("\r\n")
                if line == "":  # event boundary
                    payload = "\n".join(s[5:].lstrip() for s in buf if s.startswith("data:"))
                    buf = []
                    if not payload or payload == "[DONE]":
                        continue
                    try:
                        ev = json.loads(payload)
                    except ValueError:
                        _append(out, {"phase": "live", "raw_text": payload})
                        written += 1
                        continue
                    eid = ev.get("id")
                    if eid and eid in seen:
                        continue
                    if eid:
                        seen.add(eid)
                    _append(out, {"phase": "live", "event": ev})
                    written += 1
                else:
                    buf.append(line)
    except KeyboardInterrupt:
        pass
    except (urllib.error.URLError, OSError) as exc:
        print(f"[eventstream] stream ended: {exc}", file=sys.stderr)
    return written


def main() -> int:
    env = os.environ
    if not env.get("ANTHROPIC_API_KEY"):
        print("[eventstream] ANTHROPIC_API_KEY not set — nothing to do.", file=sys.stderr)
        return 0
    session_id = _session_id(env)
    if not session_id:
        print("[eventstream] no session id (set TRACE_SESSION_ID) — nothing to do.", file=sys.stderr)
        return 0

    base = (env.get("ANTHROPIC_BASE_URL") or DEFAULT_BASE).rstrip("/")
    out = _sink_dir(env, session_id) / "eventstream.jsonl"
    seen: set = set()

    print(f"[eventstream] session={session_id} -> {out}", file=sys.stderr)
    seed_history(base, session_id, env, seen, out)
    n = stream(base, session_id, env, seen, out)
    print(f"[eventstream] wrote {n} live events.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # noqa: BLE001 - standalone tool, fail soft
        print(f"[eventstream] fatal: {exc!r}", file=sys.stderr)
        sys.exit(0)
