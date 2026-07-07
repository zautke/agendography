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
import datetime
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


def _spill_sort_key(ts: object) -> datetime.datetime:
    """Order spilled lines by capture time. Falls back to the epoch (sorts
    first, deterministically) for a missing/unparseable ``ts`` so a corrupt
    timestamp can never raise -- it only loses its place in line."""
    if isinstance(ts, str):
        try:
            return datetime.datetime.fromisoformat(ts)
        except ValueError:
            pass
    return datetime.datetime.min.replace(tzinfo=datetime.timezone.utc)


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
        """Fold any per-pid spill files back into events.jsonl.

        Spilled lines carry a sentinel ``seq: -1`` (stamped by the caller when
        the sink lock couldn't be acquired in time -- see ``append_spill``).
        Appending them verbatim would leave that sentinel in ``events.jsonl``
        forever, permanently invisible to any consumer that filters by
        ``seq > since`` (every reconnect/catch-up path does). This method
        re-stamps each spilled line with a real seq continuing from the
        session's current high-water mark, and persists the advance to
        ``.offsets.json`` under the same lock used for normal appends, so a
        future real event can never reuse one of these seq values.

        Ordering guarantee: spilled lines are re-stamped in ascending order
        of their own envelope ``ts`` (tie-broken by spill filename, then
        original line position within that file) -- a deterministic total
        order across everything that spilled, independent of which pid's
        file happens to sort first. This orders spills correctly *relative
        to each other*; it does not retroactively reorder them against
        events already committed to ``events.jsonl`` (those keep the seq
        they were given when written) -- reassigned seq values are always
        greater than every seq already on disk, so merged lines sort after
        existing history, never inserted into the middle of it.

        Returns the number of lines merged. Returns 0 (leaving spill files
        in place for a later retry) if there was nothing to merge, or if the
        merge lock itself could not be acquired.
        """
        spills = sorted(self.dir.glob("events.spill.*.jsonl"))
        if not spills:
            return 0

        entries: list[tuple[datetime.datetime, str, int, dict]] = []
        readable: list[pathlib.Path] = []
        for spill in spills:
            try:
                data = spill.read_text(encoding="utf-8")
            except OSError:
                continue
            readable.append(spill)
            for lineno, line in enumerate(data.splitlines()):
                if not line.strip():
                    continue
                try:
                    obj = json.loads(line)
                except ValueError:
                    continue  # corrupt line -- unrecoverable, drop it
                entries.append((_spill_sort_key(obj.get("ts")), spill.name, lineno, obj))

        if not readable:
            return 0  # every spill file failed to read -- leave them in place

        merged = 0
        if entries:
            entries.sort(key=lambda e: (e[0], e[1], e[2]))
            with self.lock(tries=200, delay=0.02) as acquired:
                if not acquired:
                    return 0  # leave every spill in place; retried next merge
                state = self.load_state()
                seq = state.get("seq", 0)
                lines_out = []
                for _, _, _, obj in entries:
                    seq += 1
                    obj["seq"] = seq
                    lines_out.append(json.dumps(obj, ensure_ascii=False, separators=(",", ":")))
                self.append("\n".join(lines_out) + "\n")
                state["seq"] = seq
                self.save_state(state)
            merged = len(entries)

        for spill in readable:
            with contextlib.suppress(OSError):
                spill.unlink()
        return merged
