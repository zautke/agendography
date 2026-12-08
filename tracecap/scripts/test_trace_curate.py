#!/usr/bin/env python3
"""trace-curate keeps the richest sessions and hot ones, moves the rest, writes a manifest."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

SCRIPT = Path(__file__).with_name("trace-curate.py")


def line(event, tool=None, source="hook", ts="2026-12-01T00:00:00+00:00"):
    t = f'"{tool}"' if tool else "null"
    return f'{{"v":1,"ts":"{ts}","seq":1,"event":"{event}","tool_name":{t},"source":"{source}"}}\n'


class CurateTests(unittest.TestCase):
    def test_keep_rich_and_hot_move_rest(self):
        with tempfile.TemporaryDirectory() as tmp:
            sink, archive = Path(tmp, "sink"), Path(tmp, "cold")
            rich = [line("UserPromptSubmit"), line("SubagentStart"), line("assistant", source="tail")]
            rich += [line("PostToolUse", t) for t in ("Bash", "Read", "Edit", "Grep")]
            rich.append(line("Stop", ts="2026-12-01T01:00:00+00:00"))
            for name, lines in {"rich": rich, "poor": [line("SessionStart")], "hot": [line("SessionStart")]}.items():
                (sink / name).mkdir(parents=True)
                (sink / name / "events.jsonl").write_text("".join(lines))
            old = time.time() - 48 * 3600
            for name in ("rich", "poor"):
                for p in (sink / name, sink / name / "events.jsonl"):
                    os.utime(p, (old, old))

            run = [sys.executable, str(SCRIPT), "-s", str(sink), "-a", str(archive), "-k", "1", "-q"]
            dry = subprocess.run(run, capture_output=True, text=True)
            self.assertEqual(dry.returncode, 0, dry.stderr)
            self.assertFalse(archive.exists(), "dry run must not touch the archive")

            done = subprocess.run(run + ["--apply"], capture_output=True, text=True)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(sorted(p.name for p in sink.iterdir()), ["hot", "rich"])
            self.assertTrue((archive / "poor" / "events.jsonl").is_file())
            again = subprocess.run(run + ["--apply"], capture_output=True, text=True)  # immediate rerun
            self.assertEqual(again.returncode, 0, again.stderr)
            manifests = sorted(archive.glob("_manifest-*.json"))
            self.assertEqual(len(manifests), 2, "each run keeps its own manifest")
            manifest = max((json.loads(p.read_text()) for p in manifests),
                           key=lambda m: sum(r["action"] == "moved" for r in m["sessions"]))
            ranks = {r["session"]: r for r in manifest["sessions"]}
            self.assertEqual(ranks["rich"]["rank"], 1)
            self.assertEqual(ranks["poor"]["action"], "moved")
            self.assertEqual(ranks["hot"]["action"], "keep")

    def test_collision_with_archived_session_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            sink, archive = Path(tmp, "sink"), Path(tmp, "cold")
            for root, body in ((sink, line("SessionStart")), (archive, line("Stop"))):
                (root / "s1").mkdir(parents=True)
                (root / "s1" / "events.jsonl").write_text(body)
            old = time.time() - 48 * 3600
            for p in (sink / "s1", sink / "s1" / "events.jsonl"):
                os.utime(p, (old, old))
            r = subprocess.run([sys.executable, str(SCRIPT), "-s", str(sink), "-a", str(archive),
                                "-k", "0", "-q", "--apply"], capture_output=True, text=True)
            self.assertEqual(r.returncode, 1)
            self.assertIn("already in archive", r.stderr)
            self.assertTrue((sink / "s1" / "events.jsonl").is_file(), "sink copy must stay put")
            self.assertFalse((archive / "s1" / "s1").exists(), "must not nest into the archived dir")
            rows = json.loads(next(archive.glob("_manifest-*.json")).read_text())["sessions"]
            self.assertEqual(rows[0]["action"], "skipped-collision", "manifest records the outcome")

    def test_overlapping_sink_and_archive_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            sink = Path(tmp, "sink")
            (sink / "s1").mkdir(parents=True)
            r = subprocess.run([sys.executable, str(SCRIPT), "-s", str(sink), "-a", str(sink / "cold"),
                                "--apply"], capture_output=True, text=True)
            self.assertEqual(r.returncode, 2)
            self.assertIn("must not overlap", r.stderr)
            self.assertFalse((sink / "cold").exists())

    def test_newest_mtime_tolerates_vanishing_files(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("curate", SCRIPT)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp, "s")
            d.mkdir()
            (d / "events.jsonl").write_text("x")
            gone = d / ".offsets.json.tmp"
            gone.write_text("x")
            real_stat, real_is_file = Path.stat, Path.is_file

            def stat(self, *a, **k):  # renamed away after is_file() saw it
                if self == gone:
                    raise FileNotFoundError(self)
                return real_stat(self, *a, **k)

            Path.stat = stat
            Path.is_file = lambda self, *a, **k: True if self == gone else real_is_file(self, *a, **k)
            try:
                self.assertGreater(mod.newest_mtime(d), 0)
            finally:
                Path.stat, Path.is_file = real_stat, real_is_file

    def test_fields_after_long_cwd_are_scored(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("curate", SCRIPT)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        cwd = "/x" * 400  # 800 chars before tool_name, as build_hook_envelope orders them
        ev = (f'{{"v":1,"ts":"2026-12-01T00:00:00+00:00","seq":1,"event":"PostToolUse","cwd":"{cwd}",'
              f'"tool_name":"Bash","transcript_path":"{cwd}","source":"hook","raw":{{"tool_name":"Decoy"}}}}\n')
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp, "s")
            d.mkdir()
            (d / "events.jsonl").write_text(ev)
            m = mod.measure(d)
            self.assertEqual((m["tools"], m["tool_calls"]), (1, 1))

    def test_usage_without_required_flags(self):
        r = subprocess.run([sys.executable, str(SCRIPT)], capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)
        self.assertIn("Usage:", r.stdout)


if __name__ == "__main__":
    unittest.main()
