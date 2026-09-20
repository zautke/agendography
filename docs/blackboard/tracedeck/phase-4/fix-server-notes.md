# fix-server-notes.md — TRC-004 Fix Wave, FIX-SERVER lane

Author: FIX-SERVER. Date 2026-07-07. Scope: `apps/tracedeck/server/**` only.

## C1 (CRITICAL) — SSE catch-up double-delivery — FIXED

`src/sse.ts`: the backlog loop read each session's `state.history` live, at the
moment the loop reached that session, not a snapshot taken at connect time. A
live event landing on a not-yet-reached session got recorded into history
(visible to that session's later backlog read) *and* queued by a separate
"live buffer" listener registered before the loop — both paths flushed it,
same SSE `id:`.

Fix: a single `event` listener registered once for the whole connection
(never unregistered/re-registered mid-stream — the old `off`/`on` swap left a
window where a live event landing between the swap would've been silently
dropped, a second latent bug now also closed), plus a `sentIds` dedup set
consulted by every write path (`sink:sessionId:seq`). Whichever path — backlog
read or live-buffer flush — reaches a given id first is the only one that
sends it.

Regression test: `test/sse.test.ts`. A fake registry (not the real
`SessionRegistry` — nominal typing + private fields make that impractical to
duck-type; asserted via `as unknown as SessionRegistry`, matching how the
correctness reviewer's own throwaway repro worked) seeds session A with a
500-event backlog and session B empty; `fullHistory("tracecap","A")` — the
first call the backlog loop makes — synchronously injects a live event onto B
(mutates B's history array + emits `"event"`), reproducing the exact
precondition the real bug needed. Asserts `tracecap:B:1` appears exactly once,
plus a general no-duplicate-id invariant across the whole connection, plus
that A's full 500 events and B's live event were both still delivered (the
fix doesn't drop anything).

**Live verification against the real sink** (see below): the one real
duplicate-*looking* id pair found in a live 5s capture was `event: manifest`
and `event: event` coincidentally sharing an id string (manifest
notifications use `state.lastSeq` as their id and go through a separate
`onManifest` path, never part of the `sentIds` contract — a distinct SSE
`event:` type on the wire, not a repeat of the same DashEvent). Zero true
`event`/`marker` duplicates in that run.

## P1a + P1b — unbounded backlog / unbounded server memory — FIXED (one fix covers both)

`src/sessions.ts`: `SessionState.history`/`seqIndex` had no cap — every event
tracedeck ever tailed, for every session, stayed resident forever (perf
review measured ~450MB RSS holding 52k lifetime events). Since cold-connect
backlog (`fullHistory`) just returns `state.history` verbatim, this was also
the entire root cause of P1a (3.5s/228MB replay on a no-`since` connect).

Fix: `MAX_EVENTS = 6000` (exported, mirrors the web client's own
`sessionStore.ts` cap) ring window. New private `pushHistory(state, event)`
helper does `history.push` then `while (history.length > MAX_EVENTS)
history.shift()`, pruning the evicted entry's `seqIndex` key in lockstep.
Both `recordAndEmit` and `markDeleted`'s synthesized marker now go through
this helper (the marker path previously pushed directly, bypassing any
bound). Bounding the underlying array bounds `fullHistory`/`historySince`
(and therefore cold-connect replay) for free — no separate sse.ts change
needed for P1a.

`/api/sessions/:id/raw?seq=` (routes.ts) has no disk-fallback — it only ever
read `seqIndex` — so an evicted seq now degrades to the existing `404 "seq
not seen"` path rather than stale data. Built no new disk-refetch capability
(same POST-V1 boundary as full REST-paginated backlog per
fix-wave-plan.md) — confirmed this is a documented tradeoff, not a silent
regression, and verified via test.

Regression tests: `test/sessions.test.ts` — real `SessionRegistry` against a
real temp directory with `MAX_EVENTS + 500` tracecap `events.jsonl` lines
(synchronous, since `start()`'s `scanExisting` polls pre-existing files
inline — no chokidar timing to race). Asserts: `fullHistory().length ===
MAX_EVENTS`; the retained seqs are the *last* `MAX_EVENTS` (ring, not
truncation-from-front); `lastSeq` in session-list metadata stays the true
total even though history is bounded; an evicted seq's `getRawBySeq` is
`undefined`; a retained seq's is defined.

**Live verification against the real sink** (35 sessions, the same host the
perf reviewer measured 52,375-event/228MB/3.55s cold-connect replay against):
re-ran the identical scenario post-fix. The two previously-largest sessions
(lastSeq 10,805 and 9,211) now deliver exactly 6,000 backlog events each
(observed 6,000 and 6,006/6,005 — the +6 on two sessions is live activity
during the 5s capture window, since this very session was actively generating
trace events while the curl ran; live events are correctly never capped, only
the stored backlog is).

## M1 (server guard) + min2 — seq schema guard — FIXED, decision documented

`src/types.ts`: `DashEvent.seq` is now `z.number().int().min(0)`.

Decision for a seq<0 event (the concrete case: tracecap's Python spill
sentinel `seq:-1`, being fixed independently by FIX-CAPTURE): **reject/skip
with a logged warning**, not "emit an invalid DashEvent" and not "let it throw
and crash the tailer." Implemented inside `tracecapToDashEvent`/
`legacyToDashEvent` themselves (adapter.ts) rather than in the zod schema
alone, because letting `DashEvent.parse` throw would propagate synchronously
out of `pollTracecap`'s/`pollLegacy`'s per-line loop and abort processing of
every *subsequent* line already fetched in that poll batch too (the tailer's
cursor already advanced past them when `.poll()` built the batch — a second,
distinct data-loss bug if left as a bare throw). Both adapter functions now
return `DashEvent | null`; a negative seq (or a missing/invalid `session_id`,
see min1) logs a `console.warn` and returns `null`; `sessions.ts`'s poll loops
skip `null` (same pattern already used for `tracecapStreamToDashEvent`, which
was already nullable). The zod `.min(0)` itself still guards every other
construction path as defense-in-depth (fails loud if some future producer
ever bypasses the adapter's own check).

No dedicated M1 test was required by the task (only "document the choice");
the schema tightening is exercised indirectly by every existing adapter test
continuing to pass with non-negative seqs, and the guard logic is covered by
the min1 test updates below (same functions, same call sites).

## min1 — `String(session_id)` coercion — FIXED

`src/adapter.ts`: both `legacyToDashEvent` and `tracecapToDashEvent` used
`String(env.session_id)`, coercing a missing/non-string `session_id` to the
literal `"undefined"`/`"null"`. Now uses the existing `asString()` helper;
`null` → log + skip (folded into the same nullable-return change as M1
above, same functions, same call sites, one signature change covers both).

`test/adapter.test.ts` updated for the new `DashEvent | null` return type: a
small `expectNotNull()` helper (asserts not-null, narrows via a thrown guard)
replaces direct property access at each of the 7 call sites; the bulk
real-fixture test now filters nulls and asserts `dashEvents.length ===
merged.length` as a sanity check that the real (now-sanitized) fixture data
doesn't trip either guard.

## Med2 — sanitize committed fixtures — DONE

All 3 `test/fixtures/legacy/*/{events,control}.jsonl` + `manifest.json`
(previously real, verbatim session traces — real Windows username, real
project paths/names, real prompts, real tool I/O) rewritten in place with
synthetic content via a one-off script (not committed — ephemeral, run from
scratch, deleted after use). Approach: recursive walk of every parsed JSON
value; a small allowlist of schema-critical keys (`rec`, `seq`, `session_id`,
`agent_id`, `spawn_depth`, `isSidechain`, `type`, `uuid`, `parentUuid`,
`event`, `tool_name`, etc. — exactly what `adapter.ts`/`adapter.test.ts`
actually read/assert) passes through untouched; path-shaped keys (`cwd`,
`transcript_path`, `project_hash`, etc.) are wholesale-replaced with an
invented synthetic path (never partially regex-substituted, so no real
fragment can survive a missed pattern); every other string is wholesale
replaced with a synthetic placeholder.

Caught one gap on the first pass and fixed it before landing: an
`AskUserQuestion` tool's `tool_input`/`tool_response.answers` map is *keyed*
by the full question text — which itself embedded a real path and a real
GitHub username as a JSON object **key**, not a value. Per-key-recursion only
sanitizes values, so this survived the first pass. Fixed by treating
`tool_input`/`tool_response`/`answers`, plus any object with a sentence-like
key (>40 chars, or >20 chars with a space) as an opaque freeform blob replaced
wholesale rather than recursed into.

Verification: `grep -rinE 'meridian|harness|zautke|ForgeAgent|C:\\Users\\me\\|C--Users-me-'`
across all 9 fixture files → 0 matches (checked twice, before and after the
`answers`-key fix). Line counts unchanged (79/10, 200/100, 150/80 — every
line still parses). Subagent-bearing fixture (`dd5c43dc-...`) still has its
`agent_id`/`spawn_depth: 1`/`isSidechain: true` fields intact (these are
schema-critical, preserved verbatim, not real PII). All 19 pre-existing tests
pass unchanged against the sanitized data.

## Verification summary

- `pnpm run typecheck` — clean (src/ only; project's `tsconfig.json` doesn't
  include `test/` — pre-existing, not something this lane's scope covers).
  Ad-hoc verified the new/changed test files still typecheck clean under the
  same strict settings with `test/` temporarily included (no `any`, no
  errors) — done as a one-off check, not a permanent config change.
- `pnpm run test` — 25/25 passing (19 pre-existing + 1 new C1 regression +
  5 new P1b/P1a regression).
- `pnpm run build` — clean.
- `pnpm run lint` — pre-existing failure, unrelated to this lane's changes:
  `eslint.config.js`'s `parserOptions.project` points at `tsconfig.json`,
  which doesn't include `test/`, so type-aware lint can't parse either test
  file — confirmed via `git stash` that this fails identically on the
  unmodified tree. Not in this lane's required verification gate (task
  specified `typecheck && test && build`, deliberately omitting lint).
- Live verification: built `dist/index.js` booted on a scratch port (14559,
  not the real 14550 — a separate live tracedeck instance was already bound
  there, serving real ongoing work; left untouched) against the real
  `TRACE_DIR`/`TRACE_ROOT` sinks (35 real sessions). `/healthz`, `/api/sessions`,
  and a 5s `/api/stream` capture all confirmed working; findings above.
  Verification server cleanly stopped afterward.

## Not fixed / out of scope for this lane

- Full REST-paginated backlog (perf-findings.md Finding 1's option (c)) —
  explicitly deferred to POST-V1 per fix-wave-plan.md; the bounded-window fix
  covers V1.
- Disk-refetch fallback for an evicted `/raw?seq=` — same POST-V1 boundary;
  documented tradeoff (404 instead of stale/incorrect data), not built.
- `eslint`'s test/ tsconfig-project gap — pre-existing, not part of this
  lane's fix list or required verification gate; flagged here for whichever
  lane/orchestrator owns repo-wide tooling config.
