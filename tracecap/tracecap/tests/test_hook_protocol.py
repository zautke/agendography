#!/usr/bin/env python3
"""Exercise the real trace_entry.py process: protocol responses must preserve capture.

The trace_entry.py half of trace-capture's test/test_hook_protocol.py, moved here with the
entrypoint (zautke/dot-agents -> zautke/agentography, 2026-12-06).
"""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ENTRY = Path(__file__).resolve().parents[2] / "trace_entry.py"


class HookProtocolTests(unittest.TestCase):
    def test_codex_responses_and_capture(self):
        for event in ("PreToolUse", "Stop", "SubagentStop"):
            with self.subTest(event=event), tempfile.TemporaryDirectory() as td:
                payload = {"session_id": "protocol-check", "turn_id": "test-turn",
                           "hook_event_name": event, "cwd": td,
                           "tool_name": "Bash", "tool_input": {"command": "true"}}
                env = dict(os.environ, TRACE_DIR=td, TRACE_POACH_SNAPSHOTS="0")
                env.pop("CODEX_THREAD_ID", None)
                result = subprocess.run([sys.executable, str(ENTRY)], input=json.dumps(payload), text=True,
                                        capture_output=True, env=env, timeout=10)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout.strip(), "{}", result.stdout)
                records = list(Path(td).rglob("*.jsonl"))
                self.assertTrue(records, "observer emitted response but lost telemetry")
                self.assertTrue(any(event in p.read_text() for p in records))

    def test_legacy_pretool_permission_preserved(self):
        with tempfile.TemporaryDirectory() as td:
            env = dict(os.environ, TRACE_DIR=td)
            env.pop("CODEX_THREAD_ID", None)
            result = subprocess.run([sys.executable, str(ENTRY)], input=json.dumps({
                "session_id": "legacy", "hook_event_name": "PreToolUse"}),
                text=True, capture_output=True, env=env, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), {"permission": "allow"})


if __name__ == "__main__":
    unittest.main()
