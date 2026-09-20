# QG2 (Code/Arch) Verdict — TRC-005 Gatehouse

Author: QG2 reviewer. Date 2026-07-07. READ-ONLY pass on MAIN checkout `C:\Users\me\.agents`. No code/settings edited; all findings below are from commands run myself.

## Item 1 — tracecap tests green on Windows: **PASS**

Command:
```
python C:\Users\me\.agents\platform\claude\hooks\tracecap\tests\test_tracecap.py
```
Result: exit code `0`. `51` `[PASS]` lines, `0` `[FAIL]` lines, final line `ALL PASSED`. Covers all 9 test functions (envelope, tailer, subagent discovery, encode_cwd Windows fallback, subagent lineage, concurrency x20, rewrite detection, sweep/manifest, non-block/fail-open). Matches capture-notes.md's claim (it reports 35 "checks"; my own count of individual `[PASS]` assertion lines is 51 — different granularity of counting, same zero-failure outcome).

## Item 3 — parity vs legacy proven: **PASS** (independently re-verified, not just read from the doc)

Read `docs/blackboard/tracedeck/phase-3/capture-notes.md` §A0_6 (3/3 sessions clean, lineage/uuid/event-count parity claims). Spot-checked session `941b7ceb-a7ab-466e-b1fd-146c2153202b`, present in both sinks:
- `C:\Users\me\.claude\traces\941b7ceb-a7ab-466e-b1fd-146c2153202b\` (tracecap/new)
- `C:\Users\me\.claude-traces\941b7ceb-a7ab-466e-b1fd-146c2153202b\` (legacy)

Parsed both `events.jsonl` directly (script, not eyeballing):
- Hook-event sequence (new sink, `source:"hook"` records): `SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop, SessionEnd` — matches legacy's own hook markers (legacy has 3 `reconcile`/`global_sweep` housekeeping markers, benign/internal, as capture-notes.md already notes for other sessions).
- Tail-line (transcript replay) counts: **16 on each side.**
- Distinct transcript `uuid`s: **12 on each side, identical sets** (`set(new_uuids) == set(old_uuids)` → `True`).
- Lineage fields (`agent_id, spawn_depth, parent_tool_use_id`): both sides collapse to the single tuple `(None, 0, None)` — correct, since this session spawned no subagents.
- Manifests: both present, both non-error (new: `errors: []`; legacy: `errors: None`/absent), new sink's manifest additionally lists 32 real file-category entries (`raw/transcript.jsonl`, `raw/CLAUDE.md`, plans, sessions, shell-snapshots, backups) confirming the sweep captured actual artifacts, not just events.

This is a live, independently-reproduced match, not a re-read of the phase-3 claim.

## Item 9 — build/type/test clean, one command: **PASS** (with a real, pre-existing lint gap)

Command (from `apps/tracedeck/`):
```
pnpm check
```
= `pnpm --filter server run typecheck && pnpm --filter server run test && pnpm --filter server run build && pnpm --filter web run typecheck && pnpm --filter web run build`

Result: **exit 0.** Server `tsc --noEmit` clean; **25/25 tests pass** (4 test files); server `tsc -p tsconfig.json` build clean; web `tsc -b --noEmit` clean; web `tsc -b && vite build` clean (190 modules, dist emitted).

**Does `check` include lint? No.** Read `apps/tracedeck/package.json` directly — the `check` script chain has no `lint` step in it.

**Is lint itself clean?** No — ran separately:
- `pnpm --filter server lint` → **exit 1**, 4 parsing errors, one per test file (`adapter.test.ts`, `sessions.test.ts`, `sse.test.ts`, `tailer.test.ts`): `"parserOptions.project" has been provided ... The file was not found in any of the provided project(s)`. Root cause confirmed by reading both files: `server/tsconfig.json`'s `"include": ["src"]` excludes `test/`, but `server/eslint.config.js` points `parserOptions.project` at that same `tsconfig.json`, and the `lint` script runs `eslint src test` — so every test file fails type-aware parsing.
- `pnpm --filter web lint` → **exit 0**, clean (1 informational warning only: TanStack Virtual/React Compiler memoization note in `Lane.tsx`, not an error).

**Classification: fix-needed (not accept-as-is).** This is not a new finding — `docs/blackboard/tracedeck/phase-4/overseer-verdict.md` §B already ruled on this exact issue: `phase-2/task-dag.md:93` item 3 explicitly commits to *"pnpm build + typecheck + lint clean ... one command (pnpm check)"*, and the current implementation silently drops lint from that command while the underlying server lint is itself broken by a structural tsconfig-include gap that predates this fix wave (confirmed there via `tailer.test.ts`, an unmodified file, failing identically). TRC-004 explicitly deferred fixing it and inherited it into TRC-005's checklist. I confirm the same facts independently today: the gap is real, unresolved, and the task-dag promise is currently unmet. Recommended remediation (unchanged from phase-4's ruling): add `test` to `server/tsconfig.json`'s `include` (or split ESLint's `parserOptions.project` to cover `test/**` separately), then wire `pnpm --filter server lint && pnpm --filter web lint` into `check`. This is a MINOR/administrative gap, not a correctness defect — it should not by itself block ship, but it should not be reported as "lint clean" either.

## Item 11 — decoupling: **PASS**

**Server runs headless, zero UI:**
- `curl http://localhost:14550/healthz` → `{"ok":true}`.
- `curl -N http://localhost:14550/api/stream` (5s, no browser) → real SSE `session-list` event with live session data (tracecap sessions with growing `lastSeq`, legacy sessions too).
- `netstat -ano | grep :14551` → **no match** — the web dashboard's port is not even listening. The server is serving real data over plain curl with the dashboard process not running at all.

**tracecap runs standalone, no dashboard needed:** proven by the same evidence — with port 14551 (web) down, the `/api/stream` session list still shows multiple `tracecap`-sink sessions actively advancing (`lastSeq` in the thousands, e.g. session `b3c3c162...` at 8158, `f96c9070...` at 2635), meaning tracecap's hook-driven capture is running purely as a side effect of Claude Code hook invocations, entirely independent of any dashboard/server-consumption process.

**No cross-imports between contract/adapter and web app:**
- `grep` for `server/src,test` importing anything under `web/` → 0 matches.
- `grep` for `web/src` importing anything under `../server` or `/server/` → 0 matches.
- `server/src/adapter.ts` (the contract/adapter implementation) imports only `./types.js` (same package).
- `web/src` references to the literal string `"tracecap"` are data-layer discriminator values (`sink: z.enum(["tracecap","legacy"])`, badge labels, mock fixture naming) — not code imports of the Python tracecap package or the server's adapter module.

## TS strict / banned-pattern audit

- `server/tsconfig.json`: `"strict": true`, `"noUncheckedIndexedAccess": true` — both present.
- `web/tsconfig.app.json` (app source): `"strict": true`, `"noUncheckedIndexedAccess": true` — both present. (`web/tsconfig.node.json`, which only covers `vite.config.ts` build tooling, has `strict` but not `noUncheckedIndexedAccess` — inconsequential, not app source.)
- `grep -rn "@ts-ignore|eslint-disable|\.skip(|\.only(" server/src server/test web/src` → **zero matches**, across both packages' src and test trees.

## Summary

| Item | Verdict |
|---|---|
| 1 — tracecap tests green | PASS (exit 0, 51 PASS / 0 FAIL) |
| 3 — parity vs legacy | PASS (independently re-verified: 16/16 tail lines, 12/12 matching uuids, identical lineage tuple, both manifests clean) |
| 9 — build/type/test clean | PASS for the actual `check` chain (exit 0: server typecheck+25 tests+build, web typecheck+build all clean). Lint is NOT part of `check`, and server lint itself is broken (4/4 test files fail parsing) via a pre-existing tsconfig-include gap. Classified **fix-needed** — real gap against task-dag.md's explicit "lint clean, one command" commitment, inherited unresolved from TRC-004, MINOR severity, does not itself block ship. |
| 11 — decoupling | PASS (server serves real SSE headlessly with the dashboard port not even listening; tracecap capturing live sessions with no dashboard running; zero cross-imports either direction) |
