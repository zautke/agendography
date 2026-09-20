# fix-capture-notes.md — TRC-004 Fix Wave (M1, tracecap side)

Author: FIX-CAPTURE. Date 2026-07-07. Lane: `platform/claude/hooks/tracecap/**` only.
No commit made (per instructions — orchestrator commits).

## What was wrong (M1, correctness-findings.md #2)

`trace_entry.py` stamps a sentinel `seq=-1` on any hook event that couldn't acquire the sink
lock in time, then spills it to a per-pid `events.spill.<pid>.jsonl` file. The only place spills
were ever folded back in — `Sink.merge_spills()`, called once from `poacher.sweep()` at
`SessionEnd` — appended that spilled text **verbatim**: the `-1` sentinel was never rewritten to
a real seq, and the session's seq counter in `.offsets.json` was never advanced. Every dashboard
reconnect filters `seq > since`, so `-1` never satisfies that for any realistic cursor — the
event was captured to disk but permanently unreachable downstream.

## Fix

All changes confined to `writer.py` (`Sink.merge_spills`); `poacher.py` and `trace_entry.py`
(outside my lane) are unchanged — `poacher.sweep()`'s existing
`with contextlib.suppress(Exception): sink.merge_spills()` call needed no edit since the new
behavior lives entirely behind the same method signature (`() -> int`).

`merge_spills()` is now self-contained and does its own locked read-modify-write cycle instead
of relying on a lock already being held by the caller (it isn't — `trace_entry.py` calls
`poacher.sweep()` *after* releasing the hook's own `with sink.lock()` block):

1. Read every `events.spill.*.jsonl`, parse each line as JSON. A spill file that fails to
   *read* (OSError) is left untouched entirely (matches prior behavior — never lose data on a
   transient read failure). A line that fails to *parse* (corrupt JSON) is dropped — its spill
   file is still cleaned up once read succeeds, matching the pre-existing "never fail a sweep"
   posture.
2. Sort all parsed lines by `(envelope ts, spill filename, original line position)` — a
   deterministic total order across every pid's spill file.
3. Acquire the sink lock (`tries=200, delay=0.02`, ~4s bounded — merge only happens once per
   session at `SessionEnd`, so a longer bound than the normal per-event lock is safe and cheap).
   If the lock can't be acquired, return `0` and leave every spill file in place for a later
   retry (currently `SessionEnd` is the only merge point, so this is a known residual — see Risk
   below).
4. Under that lock: load `.offsets.json`, assign each sorted entry the next `seq` continuing
   from the session's real high-water mark, re-serialize, append in one write, then persist the
   advanced counter.
5. Only after a successful merge (or if there was nothing parseable) are the spill files deleted.

### Ordering guarantee (documented in the docstring)

Spilled lines are re-stamped in ascending order of their own envelope `ts`, tie-broken by spill
filename then original line position — deterministic regardless of which pid's file happens to
sort first alphabetically. This orders spills correctly **relative to each other**. It does
**not** retroactively reorder them against events already committed to `events.jsonl` — those
keep the seq they were given when written, and every reassigned spill seq is guaranteed greater
than the pre-merge high-water mark, so merged lines always sort *after* existing history, never
inserted into the middle of it. A spilled event captured earlier in wall-clock time than an
already-written real event can therefore still end up with a higher seq than that real event —
this is the accepted, documented trade-off (rewriting already-committed seq values would be a far
larger and riskier change to the append-only invariant).

## Test added (TDD)

`test_spill_seq_rewrite` in `tests/test_tracecap.py`: does one normal locked append (seq=1), then
manually creates two spill files (different pid names, deliberately filed in the *reverse* of
their ts order — B's file sorts alphabetically before A's numeric pid but has a later ts) to
prove the sort key is ts, not filename/append order. Asserts after `merge_spills()`:
- both lines merged (return value == 2), spill files removed
- no `seq == -1` remains, all seq positive, all seq unique, seq list is sorted (monotonic)
- A (earlier ts) got a lower seq than B (later ts) — pins the ordering guarantee
- `.offsets.json`'s `seq` counter equals `max(seqs)` — proves the counter advanced past the merge

Ran `python platform/claude/hooks/tracecap/tests/test_tracecap.py`: **36/36 PASSED** (35
pre-existing + 1 new), exit code 0.

## Live-capture regression check

Confirmed this session's own sink
(`C:\Users\me\.claude\traces\b3c3c162-bbac-405c-af15-b2216f373725\events.jsonl`) continued
growing across the edit (6560 → 6569 lines between two checks spanning several tool calls), no
`events.spill.*.jsonl` files present, `.offsets.json` intact and well-formed. The live hook path
(`trace_entry.py`'s locked-append branch) was not touched at all — only the previously-broken
`merge_spills()` internals changed.

## Risk / residual

- `merge_spills()` is currently invoked exactly once, from `poacher.sweep()` at `SessionEnd`. If
  the merge lock can't be acquired even within the widened 4s bound (extremely unlikely at
  `SessionEnd`, when no other hook process should be contending), the spills are left on disk
  un-merged with no other call site to retry them until a future code change adds one — this
  mirrors an existing structural gap (single merge point) rather than introducing a new one.
- Not in scope (per lane boundary) and left to FIX-SERVER: `DashEvent.seq` schema `.min(0)` guard
  (min2/Finding 5) so a future producer bug of this class fails loud server-side too.
