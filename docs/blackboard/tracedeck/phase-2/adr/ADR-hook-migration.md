# ADR-hook-migration — trace_entry.py vs trace-hook.py coexistence

Author: TRC-002 Capture Architect. Date 2026-07-06. Status: proposed.

Scope: the transition from the currently-live legacy comparator (`trace-hook.py` + `trace-capture/lib/*.py`, 10 entries wired in both `C:\Users\me\.claude\settings.json` and the SSoT `C:\Users\me\.agents\settings\global\claude-settings.json`) to `tracecap` (`trace_entry.py`), once the port in `ADR-capture-port.md` lands.

## 1. Confirmed: trace_entry.py already fails open unconditionally

Direct read of `trace_entry.py`:
- Lines 44-47: the `tracecap` package import itself is wrapped — `except Exception: return 0` (this is the exact clause currently swallowing the Windows `fcntl` `ImportError`, per ADR-capture-port §1).
- Lines 49-84: the entire operational body (config load, payload read, lock, append, tail, sweep) is wrapped in one more `try/except Exception: return 0` at line 82-84.
- No code path in `main()` returns non-zero or writes to stdout on failure; the docstring (`trace_entry.py:6-8`) states this is deliberate ("NEVER blocks the session"). Confirmed, not assumed.

This means adding `trace_entry.py` as an **additional** hook entry alongside `trace-hook.py` carries no new session-blocking risk — worst case on any given event, tracecap silently no-ops while the legacy hook (a structurally separate script, separate `except` boundary, separate process) continues to run and capture normally.

## 2. Event-list cross-check — the SubagentStart gap

`trace_entry.py:10-13` (docstring) recommends wiring on: `SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Notification, Stop, SubagentStop, PreCompact, SessionEnd` — **9 events**. `TAIL_EVENTS` (`trace_entry.py:26-29`) is a subset of that (7 events: drops `SessionStart` and `PreToolUse`, which never trigger a tail-pull, only a generic envelope log — correct, since neither event implies transcript growth worth catching up on).

The **10** live entries in `C:\Users\me\.claude\settings.json` (and identically in the SSoT) are: `PreToolUse, SessionStart, Stop, SubagentStop, SessionEnd, UserPromptSubmit, PostToolUse, SubagentStart, PreCompact, Notification`. **`SubagentStart` is the one event present in the live legacy wiring that `trace_entry.py`'s own docstring omits.**

This is not a code defect — `main()` has no event-name allowlist for the generic envelope-append path; any event fires `schema.build_hook_envelope()` + `sink.append()` regardless of name (`trace_entry.py:66-67`), it only special-cases `TAIL_EVENTS`/`PreCompact`/`SessionEnd` for the extra work. So wiring `trace_entry.py` on `SubagentStart` is safe and requires zero code change — it will simply log a `source: "hook", event: "SubagentStart"` envelope line with no tail-pull, which is correct (a subagent starting hasn't produced new transcript bytes yet).

**Decision:** wire `trace_entry.py` on the **full 10-event superset** (all of the legacy set, including `SubagentStart`), not the 9 from its own docstring. Reasons: (a) parity-diffing two sinks is only meaningful if both observe the identical event surface; (b) tracedeck's dashboard wants `SubagentStart` for subagent-lifecycle visibility (session/agent start boundaries), and the envelope already carries what's needed with no extra tailer work.

## 3. Sink split — two distinct env vars, two distinct on-disk schemas

Confirmed by reading both configs directly:

| | Legacy (`trace-capture/lib/config.py`) | tracecap (`tracecap/config.py`) |
|---|---|---|
| Env var | `TRACE_ROOT` | `TRACE_DIR` |
| Default | `~/.claude-traces` (`config.py:25`) | `~/.claude/traces` (`config.py:48`, derived from `CLAUDE_HOME`, default `~/.claude`) |
| Per-session files | `events.jsonl`, `control.jsonl`, `manifest.json`, `artifacts/` | `events.jsonl`, `.offsets.json`, `manifest.json`, `raw/` |
| Lock file | `.lock` (via `lock_path()`) | `.lock` (`writer.py:36`) |

**These are different environment variable names, not just different default values** — there is no risk of one component silently reading the other's override. But both would independently create `events.jsonl` and a `.lock` file with the *same names* inside a session directory if ever pointed at the same root, which would reintroduce exactly the double-writer race the Phase-1 Overseer flagged (unknowns.md #7) — this time between two write-side systems, not a write/read pair. **Both keys go in `.env` (SSoT) explicitly set to different roots, never left to default coincidentally overlapping:**

```
TRACE_ROOT=C:\Users\me\.claude-traces
TRACE_DIR=C:\Users\me\.claude\traces
```

## 4. Migration sequence: DUAL-RUN → PARITY → CUTOVER

**Phase A — DUAL-RUN (Phase 3 implementation start).**
Add 10 `trace_entry.py` hook entries to `claude-settings.json` (SSoT) alongside the existing 10 `trace-hook.py` entries — every hook event now spawns two Python processes. Do not remove or reorder the legacy entries. Sync the live `~/.claude/settings.json` from the SSoT (existing deploy path, not a new mechanism). `TRACE_DIR` and `TRACE_ROOT` both set per §3, so the two sinks land in physically separate directory trees.

**Phase B — PARITY (≥3 real sessions).**
Run at least 3 real interactive Claude Code sessions with both hooks live. For each session, diff the two sinks on `session_id`:
- Legacy: `control.jsonl` event sequence (lifecycle) + tailed transcript content reconstructable from `artifacts/`.
- tracecap: `events.jsonl` filtered to `source: "hook"` for the lifecycle sequence, and `source: "tail"` for transcript content.
- Parity criteria: same event names in the same order (allow tracecap's superset from `SubagentStart`, §2), same transcript line count tailed, same `SessionEnd` manifest file-count class (subagents/tool-results present on both sides), no `trace.rewrite_detected` markers on tracecap's side that aren't explained by an actual compaction in that session.
- A parity run that fails any of the above blocks CUTOVER; fix and re-run, don't skip.

**Phase C — CUTOVER (only after 3/3 parity passes).**
Remove the 10 `trace-hook.py` entries from **both** `C:\Users\me\.agents\settings\global\claude-settings.json` (SSoT) **and** the live `C:\Users\me\.claude\settings.json`, leaving only the 10 `trace_entry.py` entries. Take a timestamped backup of both files immediately before editing (e.g. `claude-settings.json.bak-20260706`) — this is the rollback: restoring the backup re-enables legacy capture with zero code changes if tracecap misbehaves post-cutover. Do not delete `trace-capture/` itself in this cutover — decommissioning the code is a separate, later decision once tracedeck has run against tracecap-only capture in production for a burn-in period (no fixed duration specified here; that's an operational call for whoever owns Phase 6 UAT).

## 5. Double-capture cost, and why it's acceptable

During DUAL-RUN, every one of the 10 hook events spawns **two** Python interpreter processes instead of one (legacy `trace-hook.py` + `trace_entry.py`), each doing its own stdin read, its own lock acquire, its own file I/O. Concretely: one extra `python.exe` cold start (interpreter init + stdlib import, typically tens of milliseconds) and one extra small file append per hook firing, for the duration of the dual-run window only (3+ sessions, not indefinitely). Both hook entries already carry per-event timeouts in `settings.json` (5s for fast events, 15-30s for `Stop`/`SessionEnd`/`PreCompact`) with generous headroom relative to a cold Python start; this doubling is bounded, temporary, and every existing hook already tolerates one such process — a second one is not a new class of risk, just double the constant. Acceptable because: (a) it's strictly time-boxed to the parity window, not a permanent steady state; (b) both scripts are independently fail-open, so a slow/failing one never blocks the other or the session; (c) the alternative — cutting over without a parity run — trades a bounded, measured cost for an unmeasured correctness risk on the *only* full-fidelity capture path in the whole program (per Phase-1 research-memo.md §1, Plane 3 is the sole invocation-mode-independent, non-truncated signal).

## 6. Decision

Coexistence via DUAL-RUN → PARITY → CUTOVER, full 10-event parity (including `SubagentStart`), distinct `.env` roots (`TRACE_ROOT` vs `TRACE_DIR`), timestamped-backup rollback, decommission of `trace-capture/` source explicitly deferred past this ADR's scope.
