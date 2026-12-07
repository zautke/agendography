#!/usr/bin/env python3
"""Bounded transport and marker regression checks; no remote writes."""

import base64
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("trace-sync-adagio.sh")


class TraceSyncTests(unittest.TestCase):
    def test_native_transport_and_marker(self):
        for failure in (False, True):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as tmp:
                home = Path(tmp)
                source = home / "traces" / "session"
                source.mkdir(parents=True)
                (source / "events.jsonl").write_text('{"seq":1}\n')
                commands = home / "bin"
                commands.mkdir()
                ssh = commands / "ssh"
                # Record every call separately: a successful transfer makes two
                # (extraction, then targeted permission repair).
                ssh.write_text(
                    '#!/usr/bin/env bash\n'
                    'n=$(( $(ls "$HOME"/ssh.*.args 2>/dev/null | wc -l) + 1 ))\n'
                    'printf "%s\\n" "$@" > "$HOME/ssh.$n.args"\n'
                    'cat > "$HOME/ssh.$n.stdin"\n'
                    f'exit {23 if failure else 0}\n'
                )
                ssh.chmod(0o755)
                sleep = commands / "sleep"
                sleep.write_text('#!/usr/bin/env bash\nexit 0\n')
                sleep.chmod(0o755)
                env = dict(os.environ, HOME=tmp, PATH=f"{commands}:{os.environ['PATH']}")
                result = subprocess.run(["bash", str(SCRIPT)], env=env,
                                        capture_output=True, text=True, timeout=15)
                self.assertEqual(result.returncode, 23 if failure else 0, result.stderr)

                def remote(n):
                    args = (home / f"ssh.{n}.args").read_text()
                    self.assertIn("powershell -NoProfile -EncodedCommand", args)
                    encoded = args.splitlines()[-1].split()[-1]
                    return base64.b64decode(encoded).decode("utf-16le")

                calls = len(list(home.glob("ssh.*.args")))
                # Failure: every attempt is an extraction and the chmod never runs.
                self.assertEqual(calls, 3 if failure else 2)
                extract_calls = range(1, calls + 1) if failure else (1,)
                for n in extract_calls:
                    extract = remote(n)
                    self.assertIn("tar.exe -xzf -", extract)
                    self.assertNotIn("docker", extract)
                import tarfile
                with tarfile.open(home / "ssh.1.stdin") as archive:
                    self.assertEqual(archive.extractfile("./session/events.jsonl").read(),
                                     b'{"seq":1}\n')
                if not failure:
                    repair = remote(2)
                    self.assertIn("docker run --rm -i -v", repair)
                    self.assertIn("xargs -0 -r chmod a+rX", repair)
                    # INC-2026-10-005: never chmod the whole sink recursively.
                    self.assertNotIn("chmod -R", repair)
                    shipped = (home / "ssh.2.stdin").read_text().splitlines()
                    self.assertIn("./session/events.jsonl", shipped)
                    self.assertIn("./session", shipped)
                state = home / ".agents/local/state"
                self.assertEqual((state / "trace-sync-tracecap.marker").exists(), not failure)
                self.assertFalse((state / "trace-sync-tracecap.marker.next").exists())
                self.assertFalse((state / "trace-sync.lock").exists())


if __name__ == "__main__":
    unittest.main()
