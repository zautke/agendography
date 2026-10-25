#!/usr/bin/env python3
"""tracecap hook entrypoint — registered on every Claude Code hook event.

Pure observer: reads the hook JSON payload on stdin, records a normalized event,
opportunistically tails the live transcript + sub-agent sidechains, and on
SessionEnd performs the full verbatim sweep. It NEVER blocks the session — the
whole body is wrapped so that any error (or even a missing sink) results in a
clean ``exit 0``.

On Codex events, emit a neutral JSON object; preserve Cursor's PreToolUse allow.
Observation work redirects stdout so libraries cannot leak plain text onto the
hook response channel.

Wire it in settings.json on SessionStart, UserPromptSubmit, PreToolUse,
PostToolUse, Notification, Stop, SubagentStop, PreCompact and SessionEnd
(matcher "*"). Only events verified to exist on the running version should be
registered; unknown event names are handled generically if they ever fire.
"""

from __future__ import annotations

import io
import json
import os
import sys

# Make the bundled package importable regardless of cwd / symlink layout.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# Events after which the transcript/sidechains may have advanced.
TAIL_EVENTS = {
    "UserPromptSubmit", "PostToolUse", "Notification",
    "Stop", "SubagentStop", "PreCompact", "SessionEnd",
}

_PRETOOL = {"PreToolUse", "preToolUse"}


def _read_payload() -> dict | None:
    raw = sys.stdin.read()
    if not raw or not raw.strip():
        return None
    try:
        obj = json.loads(raw)
    except ValueError:
        return None
    return obj if isinstance(obj, dict) else None


def main() -> int:
    real_stdout = sys.stdout
    sys.stdout = io.StringIO()  # swallow accidental prints during observation
    event: str | None = None
    codex_hook = bool(os.environ.get("CODEX_THREAD_ID"))
    try:
        payload = _read_payload()
        if payload is None:
            return 0
        event = payload.get("hook_event_name")
        codex_hook = codex_hook or "turn_id" in payload
        try:
            from tracecap import config, schema, writer, tailer, poacher
        except Exception:
            return 0  # package missing/broken -> never disturb the session

        try:
            cfg = config.Config()
            if not cfg.enable:
                return 0

            session_id = payload.get("session_id") or "unknown-session"
            event = payload.get("hook_event_name")
            sink = writer.Sink(cfg.session_dir(session_id))

            with sink.lock() as acquired:
                if acquired:
                    state = sink.load_state()
                    state["seq"] = state.get("seq", 0) + 1
                    env = schema.build_hook_envelope(payload, state["seq"], cfg)
                    sink.append(schema.serialize(env))
                    if event in TAIL_EVENTS:
                        tailer.pull_all(sink, state, payload, cfg)
                    sink.save_state(state)
                else:
                    # Could not lock in time: spill rather than hang.
                    env = schema.build_hook_envelope(payload, -1, cfg)
                    sink.append_spill(schema.serialize(env))

            if event == "PreCompact":
                poacher.precompact_snapshot(sink, payload, cfg)

            if event == "SessionEnd":
                poacher.sweep(sink, payload, cfg)

        except Exception:
            # Observation must never break the session.
            return 0
        return 0
    finally:
        sys.stdout = real_stdout
        # Cursor blocks PreToolUse when stdout is non-empty non-JSON.
        # Codex rejects Cursor's permission field and requires JSON for Stop.
        if codex_hook and event in _PRETOOL | {"Stop", "SubagentStop"}:
            real_stdout.write("{}\n")
            real_stdout.flush()
        elif event in _PRETOOL:
            real_stdout.write(json.dumps({"permission": "allow"}) + "\n")
            real_stdout.flush()


if __name__ == "__main__":
    sys.exit(main())
