# capture-notes.md — A0 (tracecap Port Engineer) Phase 3 evidence package

Author: A0 (TRC-003 tracecap Port Engineer). Date 2026-07-07. Status: A0_1-A0_6 complete and verified; A0_7 (CUTOVER) held for go-ahead per task brief.

Scope: `platform/claude/hooks/tracecap/{writer,discover,tailer,schema,poacher,eventstream}.py`, `platform/claude/hooks/trace_entry.py`, `platform/claude/hooks/tracecap/tests/test_tracecap.py`, and the live SSoT `settings/global/claude-settings.json` (symlinked live as `C:\Users\me\.claude\settings.json`).

## A0_1 — Portable lock (writer.py)

`writer.py` unconditionally did `import fcntl` (module top) and called `fcntl.flock(...)` directly in `Sink.lock()`'s acquire/release — hard `ImportError` on Windows, the root cause of tracecap's total inertness (ADR-capture-port.md §1). Ported the exact `try: import fcntl / except ImportError: import msvcrt` branch already proven in `trace-capture/lib/lock.py:26-31`, and branched the acquire (`msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)` at offset 0) / release (`msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)`) calls exactly as `lock.py:44-58` does. The existing `except OSError: time.sleep(delay)` retry loop needed **no other change** — both primitives raise `OSError` on failure.

## A0_2 — chmod no-op guards

- `writer.py:43` (now `Sink.ensure()`): `os.chmod(self.dir, 0o700)` guarded with `if os.name != "nt":` (kept inside the existing `contextlib.suppress(OSError)` on POSIX).
- `eventstream.py` `_append()`: same guard around its `os.chmod(path.parent, 0o700)` call.

Both are behavior-preserving on POSIX; on Windows they now no-op explicitly instead of relying on `chmod`'s harmless-but-misleading no-op semantics.

## A0_3 — `encode_cwd` fallback fix

`discover.py`'s `encode_cwd()` did `cwd.replace(os.sep, "-")` — under-collapses on Windows (leaves the drive-letter `:` and a leading dotfile `.` untouched). Replaced with a regex collapsing every non-`[A-Za-z0-9_-]` character to `-`:

```python
_NON_SLUG = re.compile(r"[^A-Za-z0-9_-]")
def encode_cwd(cwd: str) -> str:
    return _NON_SLUG.sub("-", cwd)
```

Pinned test (`test_encode_cwd_windows_fallback`, `tests/test_tracecap.py`) asserts `encode_cwd(r"C:\Users\me\.agents") == "C--Users-me--agents"`, matching this host's real, empirically-observed `~/.claude/projects/C--Users-me--agents` directory name.

## A0_3b — Subagent lineage stamping (Overseer-required correction)

Per architecture.md §3 item 1 / adapter-schema.md §0 finding 4: tracecap's `manifest.json` carries no `sources` map (that shape belongs only to the legacy sink), so lineage cannot be joined post-hoc — it must be stamped onto the tail envelope directly, at tail time.

Implementation:
- `discover.py`: added `agent_id_from(path)` (mirrors `trace-capture/lib/watchset.py:63-66` `_agent_id_from`) and `read_agent_meta(jsonl_path)` (mirrors `watchset.py:69-75` `_read_meta`, reads the sibling `agent-<hex>.meta.json` sidecar, tolerant of missing/malformed).
- `schema.py`: `build_tail_envelope()` gained `agent_id`, `spawn_depth` (default `0`), `parent_tool_use_id` parameters, stamped as new top-level envelope fields on every tail record.
- `tailer.py` `_pull_source()`: on first pull of a `subagents/agent-<hex>.jsonl` source, derives `agent_id` from the filename and reads its `.meta.json` sidecar **once**, caching the three lineage values in the persisted per-source `state["sources"][relkey]` dict (never re-read per line, per architecture.md §3 item 1's explicit requirement). Root-session tail lines get `agent_id=None, spawn_depth=0, parent_tool_use_id=None` (parity with legacy's own root-session convention, adapter-schema.md §3.4).

Pinned test (`test_subagent_lineage`) is grounded in a real sidecar sampled from this host (`~/.claude/projects/C--Users-me/a11fc35c-7239-4bd1-a21b-9929f6266796/subagents/agent-a5c203f03dab77a47.meta.json` = `{"agentType":"general-purpose","description":"Research multi-agent orchestration SOTA","toolUseId":"call_0ihudwkl","spawnDepth":1}`), asserting the tail envelope's `agent_id`/`spawn_depth`/`parent_tool_use_id` match the sidecar and the root-session tail line carries `agent_id=None, spawn_depth=0`.

**Live production confirmation** (not just unit-tested): a real subagent spawned mid-session (agent_id `a43f7d922a75f4d7b`, `parent_tool_use_id: toolu_019ZCQBGsUB4QVBVmo9krHuX`, `spawn_depth: 1`) was captured with correct lineage on all 4 of its tail lines within seconds of being spawned — see §A0_6 below.

## A0_3c (incidental fix, found during A0_4 test-suite run) — `poacher.py` sink-path separator

Running the full suite post-port surfaced a genuine, previously-latent Windows bug unrelated to the ADR's enumerated list: `poacher.py`'s `sweep()` built each manifest `files[].sink` key via `str(dst.relative_to(sink.dir))`, which yields native `\` separators on Windows (`raw\transcript.jsonl`). This breaks two consumers: (a) `test_sweep`'s own assertions (which expect forward-slash keys), and (b) the Node.js adapter (adapter-schema.md), which the manifest is written for. Confirmed legacy already normalizes the equivalent key with `.as_posix()` (`trace-capture/lib/artifacts.py:68`), so this was a real parity gap, not a test bug. Fixed: `rel = dst.relative_to(sink.dir).as_posix()`.

## A0_4 — Unit suite green on Windows

Invocation per capture-test-plan.md §1 (not pytest — the suite's own `tmp`-arg harness):
```
python C:\Users\me\.agents\platform\claude\hooks\tracecap\tests\test_tracecap.py
```

**Pre-port baseline** (evidence of the documented inertness, ADR-capture-port.md §1): 12 of 24 checks failed, all downstream of the `fcntl` `ImportError` (envelope/tailer/subagent/concurrency/rewrite/sweep all no-op'd).

**Post-port** (after A0_1-A0_3c, including the 2 new pinned tests, 9 test functions / 35 checks total):
```
ALL PASSED
EXIT_CODE=0
```
Full pass list: `test_envelope_verbatim`, `test_tailer`, `test_subagent_discovery`, `test_encode_cwd_windows_fallback`, `test_subagent_lineage`, `test_concurrency` (20 concurrent processes, all 20 lines land, `seq` contiguous 1..20 — the ported lock's core regression check), `test_rewrite`, `test_sweep`, `test_non_block`.

## A0_5 — DUAL-RUN wiring

Safety protocol followed exactly per the task brief:
1. Timestamped backup taken **before** any edit: `settings/global/claude-settings.json.bak-20260707-004149`.
2. Script (`wire_dual_run.py`, scratch) added 10 `trace_entry.py` hook entries (command `python "C:\Users\me\.agents\platform\claude\hooks\trace_entry.py"`, one per event, timeout mirrored 1:1 from the existing legacy entry for that event) **alongside** — never replacing or reordering — the 10 existing `trace-hook.py` entries, for all 10 events: `PreToolUse, SessionStart, Stop, SubagentStop, SessionEnd, UserPromptSubmit, PostToolUse, SubagentStart, PreCompact, Notification`.
3. Added explicit `TRACE_DIR`/`TRACE_ROOT` to the settings `env` block (`C:\Users\me\.claude\traces` / `C:\Users\me\.claude-traces` per env-ssot.md §2 — same "no `.env` interpolation reaches hook subprocesses" exception already ratified for the OTel keys in architecture.md §4), so the two sinks are distinct roots by construction, not coincidence.
4. Validated: re-parsed the file from disk after writing, asserted `model` key unchanged, asserted no top-level key dropped, asserted every one of the 10 events has both a `trace-hook.py` and a `trace_entry.py` entry present. All assertions passed (`VALIDATION_OK`).
5. Confirmed the live `C:\Users\me\.claude\settings.json` (symlink) parses and reflects the change immediately — no separate sync step exists (architecture.md's confirmed symlink fact).
6. Confirmed `trace_entry.py` fail-opens before wiring: `main()`'s package import (lines 44-47) and its entire operational body (lines 49-84) are each wrapped in `try/except Exception: return 0`; no code path writes to stdout or returns non-zero.

**Concurrent-edit note (worth recording, not a defect):** a second backup, `claude-settings.json.bak-20260707-004355`, appeared ~2 minutes after mine — the Grafana lane applying its OTel `env` block per architecture.md §4's decoupled-timing ruling. Diffed all three states (mine-before, their-before, current-live): no lost update — the Grafana lane's backup already contained my hooks/env changes (sequential, not racing), and the current live file has all three edits' contents (10x2 hook entries, `TRACE_DIR`/`TRACE_ROOT`, and the 7 OTel keys) with `model` still `claude-fable-5[1m]` throughout. Verified via `verify_wiring.py` (scratch) re-run against the live file after the concurrent edit landed.

## A0_6 — PARITY (3/3 sessions, clean)

Diffed per capture-test-plan.md §2.2 (`parity_diff.py`, scratch), windowed to the overlap between the two sinks where a session's `SessionStart` predates the wiring edit (see session 1 below — an inherent, one-time artifact of retrofitting dual-run onto an already-running fleet, not a capture defect; the two brand-new sessions below have no such window issue).

| Session | Lifecycle observed | Event order/count | Transcript fidelity (uuid-level) | Lineage | Manifest/SessionEnd |
|---|---|---|---|---|---|
| `b3c3c162-bbac-405c-af15-b2216f373725` (this agent's own long-running session; SessionStart predates wiring, windowed to post-wiring ts) | `PreToolUse/PostToolUse` x hundreds, plus 1 real `UserPromptSubmit`/`SubagentStart`/`SubagentStop`/`Stop` cycle generated mid-task (see below) | Exact match, 0 mismatches | 2845/2845 lines, 2568/2568 distinct uuids, 0 gaps either direction | 2080 tail lines carry non-null `agent_id`, verified against the specific freshly-spawned subagent (see below) | n/a (session still open) |
| `941b7ceb-a7ab-466e-b1fd-146c2153202b` (fresh, full lifecycle entirely under dual-run) | `SessionStart→UserPromptSubmit→PreToolUse→PostToolUse→Stop→SessionEnd` | Exact match, 0 mismatches (legacy's 2 extra `rec:"marker"` lines are its own internal `reconcile`/`global_sweep` housekeeping markers — confirmed by reading their content — not session data; no tracecap analog needed) | 16/16 lines, 12/12 distinct uuids, 0 gaps | n/a (no subagents in this short session) | Both manifests present; same file categories (transcript, plans, sessions, shell-snapshots, backups, CLAUDE.md); tracecap `errors: []` |
| `fb08f6b3-47bb-4ccd-809a-7a388de8b20f` (fresh session, ongoing) | `SessionStart→UserPromptSubmit→PreToolUse x3→PostToolUse x2` | Exact match, 0 mismatches (1 legacy-only `reconcile` marker, same benign class as above) | 15/15 lines, 12/12 distinct uuids, 0 gaps | n/a | n/a (session still open) |

**SubagentStart/SubagentStop specifically:** to directly exercise this pair (not just infer it from the code path), spawned a trivial no-op subagent from session `b3c3c162` mid-task. Result: `SubagentStart: 1, SubagentStop: 1` on **both** sinks, exact match. The subagent's own sidechain (`subagents/agent-a43f7d922a75f4d7b.jsonl`) was tailed within seconds with correct stamped lineage: `agent_id: "a43f7d922a75f4d7b"`, `spawn_depth: 1`, `parent_tool_use_id: "toolu_019ZCQBGsUB4QVBVmo9krHuX"` (the exact `Task` tool-use id that spawned it) — 4 tail lines, all correctly attributed.

**Concurrency (capture-test-plan.md §2.3):**
- In-suite `test_concurrency` (20 real concurrent `trace_entry.py` subprocesses against one session id): **PASS**, all 20 lines land, `seq` contiguous 1..20 — re-verified as part of the A0_4 green run above, on the ported Windows lock, not simulated.
- Live-session check: session `b3c3c162` accumulated 3061+ tracecap events and 2848+ legacy events across a long real working session with heavy concurrent tool-call activity (including the subagent spawn overlapping with this agent's own continued tool use — the exact "parent + subagent firing near-simultaneously" scenario the lock exists for) with **zero** `seq` duplicates, strictly monotonic `seq`, and **zero** `events.spill.*.jsonl` files remaining at any check point (i.e., the lock was never contended long enough to force a spill, or any spill that did occur was already folded back in — either way, no evidence of loss or corruption).
- Zero unexplained `trace.rewrite_detected` markers across all 3 sessions.

**Acceptance gate (capture-test-plan.md §3): all three conditions met** — §2.1 suite green (35/35, exit 0), §2.2 parity clean 3/3, §2.3 both concurrency checks clean.

## A0_7 — CUTOVER: HELD

Per the task brief, cutover (removing the 10 legacy `trace-hook.py` entries) is **held pending explicit go-ahead** from the team lead, despite the 3/3 parity bar being met — this is the one genuinely hard-to-reverse step (it removes the currently-working legacy capture path from every live session on this host).

**Rollback script, written and independently verified working:** `docs/blackboard/tracedeck/phase-3/rollback-cutover.py`.
- `--list` correctly enumerates all timestamped backups under `settings/global/`.
- `--restore <name> --dry-run` correctly validates a target backup's JSON and reports its hook-event-type count / `model` value without writing anything (verified against the real `claude-settings.json.bak-20260707-004149` backup: reports 10 hook event types, `model='claude-fable-5[1m]'`).
- On real (non-dry-run) restore, it additionally takes one more safety copy of whatever is live *before* overwriting, and re-validates the restored file parses before declaring success — if the restored file somehow failed to parse, it immediately restores its own safety copy rather than leaving a malformed file live.

When cutover is approved: take a new timestamped backup, remove the 10 `trace-hook.py` entries from the live SSoT (leaving the 10 `trace_entry.py` entries untouched), validate JSON, and record the new backup's filename here for the rollback script to target if needed.

## Files touched

- `platform/claude/hooks/tracecap/writer.py` — A0_1, A0_2
- `platform/claude/hooks/tracecap/eventstream.py` — A0_2
- `platform/claude/hooks/tracecap/discover.py` — A0_3, A0_3b
- `platform/claude/hooks/tracecap/schema.py` — A0_3b
- `platform/claude/hooks/tracecap/tailer.py` — A0_3b
- `platform/claude/hooks/tracecap/poacher.py` — A0_3c (sink-path posix normalization)
- `platform/claude/hooks/tracecap/tests/test_tracecap.py` — 2 new pinned tests
- `settings/global/claude-settings.json` (live SSoT, symlinked) — A0_5, additive only
- `docs/blackboard/tracedeck/phase-3/rollback-cutover.py` — new, A0_7 prep
- `docs/blackboard/tracedeck/phase-3/capture-notes.md` — this file

No changes to `trace-capture/lib/*` (reference-only, per scope) or to `writer.Sink`'s public signatures / the `yield acquired: bool` contract `trace_entry.py` depends on.
