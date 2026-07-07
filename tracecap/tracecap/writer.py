"""Atomic, concurrency-safe sink writer.

One append-only ``events.jsonl`` stream per session, guarded by a single
``flock`` so that many concurrent hook processes (parent + sub-agents firing
PostToolUse/SubagentStop near-simultaneously) never interleave a line or race
the offset/seq state. If the lock can't be acquired within a bounded retry, the
line is spilled to a per-pid file (merged at SessionEnd) rather than ever
hanging the hook — observation must never block the session.
"""

from __future__ import annotations

import contextlib
import json
import os
import pathlib
import time

try:  # POSIX
    import fcntl  # type: ignore
    _POSIX = True
except ImportError:  # Windows
    import msvcrt  # type: ignore
    _POSIX = False


def _write_all(fd: int, data: bytes) -> None:
    """Write every byte, tolerating short writes (os.write may write < len)."""
    view = memoryview(data)
    while view:
        n = os.write(fd, view)
        if n <= 0:  # pragma: no cover - defensive
            raise OSError("os.write made no progress")
        view = view[n:]


class Sink:
    def __init__(self, session_dir: str | os.PathLike) -> None:
        self.dir = pathlib.Path(session_dir)
        self.events_path = self.dir / "events.jsonl"
        self.state_path = self.dir / ".offsets.json"
        self.lock_path = self.dir / ".lock"

    # -- directory + lock ---------------------------------------------------

    def ensure(self) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        if os.name != "nt":
            with contextlib.suppress(OSError):
                os.chmod(self.dir, 0o700)

    @contextlib.contextmanager
    def lock(self, tries: int = 50, delay: float = 0.01):
        """Bounded, non-blocking exclusive lock. Yields True if acquired."""
        self.ensure()
        fd = os.open(str(self.lock_path), os.O_CREAT | os.O_RDWR, 0o600)
        acquired = False
        try:
            for _ in range(max(1, tries)):
                try:
                    if _POSIX:
                        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    else:
                        # Lock a single byte at offset 0, non-blocking.
                        os.lseek(fd, 0, os.SEEK_SET)
                        msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                    acquired = True
                    break
                except OSError:
                    time.sleep(delay)
            yield acquired
        finally:
            if acquired:
                with contextlib.suppress(OSError):
                    if _POSIX:
                        fcntl.flock(fd, fcntl.LOCK_UN)
                    else:
                        os.lseek(fd, 0, os.SEEK_SET)
                        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
            os.close(fd)

    # -- offset/seq state ---------------------------------------------------

    def load_state(self) -> dict:
        try:
            return json.loads(self.state_path.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            return {"seq": 0, "sources": {}}

    def save_state(self, state: dict) -> None:
        tmp = self.state_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(state), encoding="utf-8")
        os.replace(str(tmp), str(self.state_path))

    # -- append -------------------------------------------------------------

    def append(self, text: str) -> None:
        """Append already-serialized line(s) to the single events stream."""
        if not text:
            return
        self.ensure()
        fd = os.open(str(self.events_path), os.O_CREAT | os.O_WRONLY | os.O_APPEND, 0o600)
        try:
            _write_all(fd, text.encode("utf-8"))
        finally:
            os.close(fd)

    def append_spill(self, text: str) -> None:
        """Fallback append when the lock could not be acquired."""
        if not text:
            return
        self.ensure()
        spill = self.dir / f"events.spill.{os.getpid()}.jsonl"
        fd = os.open(str(spill), os.O_CREAT | os.O_WRONLY | os.O_APPEND, 0o600)
        try:
            _write_all(fd, text.encode("utf-8"))
        finally:
            os.close(fd)

    def merge_spills(self) -> int:
        """Fold any per-pid spill files back into events.jsonl. Returns lines merged."""
        merged = 0
        for spill in sorted(self.dir.glob("events.spill.*.jsonl")):
            try:
                data = spill.read_text(encoding="utf-8")
            except OSError:
                continue
            if data:
                self.append(data)
                merged += data.count("\n")
            with contextlib.suppress(OSError):
                spill.unlink()
        return merged
