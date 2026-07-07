# capture-test-plan — Windows verification for tracecap port + migration

Author: TRC-002 Capture Architect. Date 2026-07-06. Status: proposed (Phase 3 executes).

## 1. Correction to the assumed invocation

The kickoff brief assumed `python -m pytest platform\claude\hooks\tracecap\tests\test_tracecap.py -v` and asked for its PowerShell/direct-pytest equivalent. Direct read of `test_tracecap.py` and its runner shows **this suite is not pytest-based at all** — it is a stdlib-only script with its own `check()`/`main()` harness (no `assert`, no pytest fixtures). Its `test_*` functions each take a positional `tmp: pathlib.Path` argument that `main()` supplies itself via `tempfile.TemporaryDirectory()` (lines 226-238) — pytest would try to satisfy that same name via fixture injection, find no fixture literally named `tmp` (pytest ships `tmp_path`/`tmpdir`, not `tmp`), and error out on collection for every test. Confirmed against `tests/run_tests.sh:5`, which simply does `exec python3 "$DIR/test_tracecap.py"` — no pytest anywhere in the existing tooling.

**Correct Windows invocation (PowerShell), no pytest involved:**
```powershell
python C:\Users\me\.agents\platform\claude\hooks\tracecap\tests\test_tracecap.py
```
Exit code `0` = all checks passed (per `main()`'s `return 1 if _failures else 0`, `test_tracecap.py:239`); non-zero = at least one `[FAIL]` line printed above the summary. This must be run **after** the `ADR-capture-port.md` fixes land — as-is today, every test that reaches `writer.py`'s `import fcntl` will fail immediately on Windows (see ADR-capture-port §1), so a pre-port run is expected to fail and is not itself the acceptance gate; the post-port run is.

## 2. Test matrix

### 2.1 Unit/integration suite (post-port)
Run the invocation in §1 on Windows. All 7 existing test functions must pass unmodified: `test_envelope_verbatim`, `test_tailer`, `test_subagent_discovery`, `test_concurrency`, `test_rewrite`, `test_sweep`, `test_non_block`. No test logic changes are expected from the port — only the module-level lock/import mechanics change, and the suite already runs the entrypoint as a real subprocess (`run_entry()`, lines 31-38), so it exercises the actual Windows lock path end-to-end, not a mock.

Add one new pinned assertion (new test function or extend an existing one) for the `discover.py` fallback fix (ADR-capture-port §2 item 6):
```python
from tracecap.discover import encode_cwd
assert encode_cwd(r"C:\Users\me\.agents") == "C--Users-me--agents"
```
This is pinned to this host's actual, empirically-observed `~/.claude/projects` directory naming (verified live via directory listing during ADR authorship) — not a guess at Claude Code's undocumented internal algorithm.

### 2.2 Live parity procedure (legacy trace-hook.py vs tracecap, one real session)
1. Confirm DUAL-RUN wiring is live (both `trace-hook.py` and `trace_entry.py` registered on all 10 events, per `ADR-hook-migration.md` §2/§4) and `.env` sets distinct `TRACE_ROOT` / `TRACE_DIR` roots (§3 of that ADR).
2. Run one real interactive Claude Code session on Windows that exercises: a normal prompt/response turn, at least one tool call (`PreToolUse`/`PostToolUse`), at least one subagent spawn+stop (`SubagentStart`/`SubagentStop`), and a clean `SessionEnd`.
3. Locate the session under both sinks: `%USERPROFILE%\.claude-traces\<session_id>\` (legacy) and `%USERPROFILE%\.claude\traces\<session_id>\` (tracecap).
4. Diff:
   - Event order: legacy `control.jsonl` lifecycle sequence vs tracecap `events.jsonl` filtered to `"source":"hook"` — same event names in the same relative order, allowing tracecap's `SubagentStart` entry (expected superset, not a discrepancy).
   - Transcript fidelity: legacy's tailed/poached transcript content vs tracecap's `"source":"tail"` lines reconstructed in `session_id`-order — same set of transcript lines, no gaps, no duplicates.
   - `SessionEnd` completeness: legacy's `artifacts/` sweep vs tracecap's `manifest.json` `files[]`/`counts` — same categories present (subagents, tool-results, session metadata), same `errors: []` (or matching non-fatal errors on both sides).
5. Record the diff result in the Phase-2 blackboard (or hand to Phase 4 adversarial review as evidence) — a parity run is not "done" until this diff is written down, per the DUAL-RUN → PARITY → CUTOVER gate in `ADR-hook-migration.md` §4. Repeat for a total of **3** sessions before CUTOVER is permitted.

### 2.3 Concurrency test (parent + subagent hooks simultaneously, no lost/dup/corrupt lines)
Two levels:
- **Already covered, must re-pass:** `test_concurrency` in the existing suite spawns 20 concurrent `trace_entry.py` subprocesses against one session id and asserts all 20 lines land with contiguous `seq` 1..20 (`test_tracecap.py:117-135`). This directly exercises the ported lock under real OS-level process concurrency on Windows (not simulated) — it is the single most important post-port regression check, since it's the exact scenario (`writer.py`'s file comment: "many concurrent hook processes (parent + sub-agents firing PostToolUse/SubagentStop near-simultaneously)") the lock exists for.
- **New, live-session level:** during the §2.2 parity session, deliberately trigger a parent-tool-call and a subagent tool-call close together in wall-clock time (e.g., a prompt that both edits a file directly and spawns a subagent that also edits a file) and confirm in tracecap's `events.jsonl`: (a) no interleaved/malformed JSON lines (every line parses independently), (b) `seq` values are strictly increasing with no duplicates across the whole file, (c) if the lock was ever contended, a corresponding `events.spill.<pid>.jsonl` appears and is folded back in by the `SessionEnd` sweep's `merge_spills()` (`poacher.py:143-144`) rather than silently dropped — verify by checking no spill files remain after `SessionEnd` and that the merged line count matches `manifest.json`'s `counts.events`.

## 3. Acceptance gate for Phase 3 sign-off

All of: §2.1 suite green on Windows post-port; §2.2 parity diff clean for 3/3 sessions; §2.3 both concurrency checks clean. Only then does `ADR-hook-migration.md`'s CUTOVER step apply.
