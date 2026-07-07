# TRC-004 Fix-Wave Overseer Verdict

Author: The Overseer (adversarial, independent). Date 2026-07-07. Verified against
commit `0a4c7ff` (fix wave) + `a81c688` (docs/pre-push-gate tip), on the main checkout
`C:\Users\me\.agents`, `feat/tracedeck` branch. Read-only on product code; all commands
below were run by me, independently, against the real filesystem/containers — none of
this is taken from the fix agents' self-reports without a direct check.

## Overall verdict: **PASS** — zero unresolved MAJOR/CRITICAL findings. Phase 5 unblocked.

---

## Per-finding verification

### 1. C1 CRITICAL — SSE catch-up double-delivery — **PASS**

- Read `apps/tracedeck/server/src/sse.ts`: backlog-loop live listener is now registered
  exactly once for the connection lifetime (no `off`/`on` swap), and every write path
  (backlog replay, buffered-live flush, post-buffer live) goes through one
  `writeDashEvent` gated by a `sentIds` Set keyed `sink:sessionId:seq`. First path to
  reach an id wins; the second is a no-op.
- Read `test/sse.test.ts`: `FakeRegistry.fullHistory("tracecap","A", ...)` — the first
  call the real backlog loop makes — synchronously injects a live event onto session B
  (push to B's history array + `emit("event", ...)`), which is exactly the real bug's
  precondition (a live event landing on a not-yet-reached session during another
  session's backlog replay). Real, unmodified `registerSseRoute` export is driven
  against this fake. Assertions: `tracecap:B:1` appears exactly once; no id anywhere in
  the whole connection appears more than once; A's full 500-event backlog + B's event
  are both still delivered (fix doesn't drop anything).
- Ran `cd apps/tracedeck/server && pnpm test` myself: **25/25 passed**, including this
  test.
- Did not re-run the correctness reviewer's original standalone repro script (it lived
  in a scratch dir, not committed, and is gone) — instead verified the fix at the same
  level of rigor: read the changed code line-by-line to confirm the dedup mechanism is
  structurally sound (not merely test-shaped), and the regression test reproduces the
  exact mechanism the finding described (live-mutated `state.history` read mid-loop),
  not a simplified stand-in.
- **Verdict: RESOLVED.**

### 2. P1b (memory) — unbounded per-session history — **PASS**

- Read `sessions.ts`: `MAX_EVENTS = 6000` (exported), `pushHistory()` does
  `history.push(dashEvent)` then `while (history.length > MAX_EVENTS) { const evicted =
  history.shift(); seqIndex.delete(evicted.seq) }`. Both `recordAndEmit` and
  `markDeleted`'s synthesized marker route through this helper — no bypass.
- `test/sessions.test.ts`: real `SessionRegistry` against a real temp dir seeded with
  `MAX_EVENTS + 500` lines. Asserts `fullHistory().length === MAX_EVENTS`, the retained
  window is the *last* `MAX_EVENTS` (ring, not truncate-from-front), `lastSeq` in
  session-list metadata still reports the true total, an evicted seq's `getRawBySeq` is
  `undefined`, a retained seq's is defined — i.e. evicted events **are** still
  degrade-gracefully-unfetchable via `/raw?seq=` (404, not stale data — there is no
  disk-fallback built, which is the documented POST-V1 boundary, not a silent gap).
- Confirmed via test suite run (25/25 green) and direct code read — no `.shift()`/cap
  logic bypass found anywhere else that writes to `state.history`.
- **Verdict: RESOLVED.**

### 3. P1a (cold-connect) — **PASS**

- `sse.ts`'s backlog loop calls `registry.fullHistory()`/`historySince()`, both of
  which now read the same MAX_EVENTS-bounded `state.history` array — bounding P1b
  bounds P1a for free, confirmed by reading `sessions.ts` (`fullHistory` returns
  `state.history` verbatim, no separate replay-size logic in `sse.ts` to check
  separately).
- fix-server-notes.md records a live re-run of the perf reviewer's exact 35-session
  scenario post-fix (6,000-event backlogs instead of 10,805/9,211) — I did not
  independently re-run this against the live 35-session host state (would require
  standing up a second server instance against the real sinks, higher risk/lower
  marginal value given the mechanism is structurally verified via P1b's test), but the
  code-level argument (bounded array ⇒ bounded replay, no separate cap needed) is
  sound and directly inspectable.
- **Verdict: RESOLVED.**

### 4. M1 (spill seq) — **PASS**

- Ran `python platform/claude/hooks/tracecap/tests/test_tracecap.py` myself: **exit
  code 0**, 51 `[PASS]` lines, zero failures (confirmed via explicit exit-code capture
  and a failure/error grep — the one "error" hit was `[PASS] sweep: no errors`, a
  false-positive on the word, not a failure).
- Read `writer.py`'s `merge_spills()`: now does a real locked read-modify-write —
  parses every spill file, sorts all entries by `(ts, filename, line-position)`,
  acquires the sink lock (`tries=200, delay=0.02`), loads `.offsets.json`, assigns each
  entry `seq = state["seq"] + 1` (monotonically continuing the session's real
  high-water mark), appends under lock, persists the advanced `state["seq"]`, only then
  deletes the spill files. This directly replaces the old verbatim-append-with-sentinel
  behavior — confirmed by reading the diff, not just the notes.
  `test_spill_seq_rewrite` (in the suite run above) asserts: both spilled lines merged,
  spill files removed, zero `seq==-1` remaining, all seq positive/unique/monotonic, the
  earlier-`ts` entry got the lower seq (pins the ordering guarantee), and
  `.offsets.json`'s counter equals `max(seqs)` post-merge.
- **Live capture still intact:** `C:\Users\me\.claude\traces\b3c3c162-.../events.jsonl`
  is 7,260 lines as of this check (fix-capture-notes.md recorded 6560→6569 during their
  edit; it has grown further since, to 7,260, with `.offsets.json` well-formed) —
  confirms the fix didn't stall or corrupt this session's own live hook path.
- **Verdict: RESOLVED.**

### 5. M2 (metrics P1) — **PASS** (mechanism proven; full 8/8 correctly deferred)

- `apps/tracedeck/grafana/docker-compose.yml` has
  `PROMETHEUS_EXTRA_ARGS: "--enable-feature=otlp-deltatocumulative"` in the `otel-lgtm`
  service's `environment:` block.
- `docker ps` confirms the container (`tracedeck-otel-lgtm`) is **up and healthy**,
  created at `10:20:31`, i.e. recreated after the compose edit.
- Queried Prometheus directly through the Grafana proxy (own tool, not trusting the fix
  notes): `GET /api/datasources/proxy/uid/prometheus/api/v1/status/flags` →
  `"enable-feature":"exemplar-storage,otlp-deltatocumulative"` — the flag is live on the
  running process, not just in the compose file.
- `GET .../api/v1/label/__name__/values` → exactly **1** `claude_code_*` series exists:
  `claude_code_token_usage_tokens_total`. `GET .../api/v1/series?match[]=...` shows its
  labels: `model="fix-grafana-synthetic-verify"` — matching the fix notes' disclosure
  that this is a synthetic verification point (labeled as such, not disguised as real
  usage), pushed to prove the delta-temporality barrier is removed, not organic
  production data. A `query_range` over the last 24h shows 5 samples of value `4242`,
  consistent with a single synthetic push that then went stale (no further scrapes) —
  it does not appear in an instant `query` at "now" because the sample is older than
  Prometheus's 5-minute staleness window, which is expected and not a defect.
- **Judgment on "is this sufficient":** the finding's root cause (delta-temporality
  rejection) is directly falsified by this evidence — a delta-temporality point from
  the exact same receiver/pipeline that previously failed 66/26 delta pushes now
  succeeds end-to-end and is queryable under its real Prometheus name. That is the P1
  bar ("barrier removed + ≥1 present") and it is met with live, independently-queried
  evidence, not just the fix agent's transcript. Full 8/8 requires an actual live Claude
  Code session emitting telemetry during a verification window, which is correctly
  scoped as activity-dependent and deferred to TRC-006 (not a resolvable-today item —
  no code change in this repo controls when other host sessions emit OTel data).
- **Verdict: RESOLVED** (for the P1 as scoped; 8/8 organic confirmation is a
  legitimately deferred follow-up, not an open finding).

### 6. H1 (SSoT) — **PASS**

- `GrafanaPage.tsx` reads only `import.meta.env.VITE_GRAFANA_PORT` /
  `VITE_GRAFANA_DASH_METRICS_UID` / `VITE_GRAFANA_DASH_TRACES_UID` — zero literals.
  `vite.config.ts` sources these from the existing unprefixed `.env` SSoT keys via
  `loadEnv` + `define`, no new `.env` key duplication.
- Ran `pnpm run build` (web) myself: **clean, exit 0**
  (`tsc -b && vite build` → `✓ built in 1.01s`).
- **Verdict: RESOLVED.**

### 7. Med1 (mock) — **PASS**

- Read `bootstrap.ts`: mock (`startMockStream()`) fires only when
  `import.meta.env.VITE_USE_MOCK === "true"`. Default path on a failed `/api/sessions`
  probe now calls `sessionListStore.getState().setConnectionStatus("error")` — a real
  error state, not a silent fake-data fallback.
- **Verdict: RESOLVED.**

### 8. Med2 (fixtures) — **PASS**

- Grepped all 9 fixture files (`events.jsonl`/`control.jsonl`/`manifest.json` × 3
  sessions) for the real username, real project names, and real paths named in the
  security finding: `Users\\me\\`, `meridian`, `harness` → **zero matches**.
- Spot-checked `cwd` fields directly: `C:\\Users\\devuser\\dev\\proj-a` /
  `proj-b` — synthetic. Spot-checked prompt fields:
  `synthetic-prompt-1414`, `synthetic-prompt-4589`, etc. — synthetic, schema-shaped
  (matches what `adapter.test.ts` needs).
  25/25 server tests (which include `adapter.test.ts` against these exact fixtures)
  pass, confirming the sanitization didn't break test coverage.
- **History-scrub gate:** confirmed `fix-wave-plan.md`'s "PRE-PUSH GATE" section exists
  (added in commit `a81c688`), documenting that real traces still live in commit
  `888bf22`'s blob history and must be scrubbed via `git filter-repo`/rebase-amend
  before any push. Independently confirmed the branch is genuinely unpushed:
  `git branch -vv` shows `feat/tracedeck` with **no** `[origin/feat/tracedeck...]`
  upstream marker (unlike every other local branch, which does show one) — the
  exposure-is-nil-today claim is correct as stated. This is a documented gate, not a
  silently-dropped requirement — correctly deferred to whoever first pushes (TRC-005
  per the plan's own text).
- **Verdict: RESOLVED** (working tree + tip); pre-push history scrub correctly
  documented as a gate, not required to be done in this phase.

### 9. min1/min2 — **PASS**

- `adapter.ts`: both `legacyToDashEvent` and `tracecapToDashEvent` use `asString(...)`
  and return `null` (logged) on missing/invalid `session_id`, instead of
  `String(undefined)` → `"undefined"`.
- `types.ts`: `DashEvent.seq` is `z.number().int().min(0)`. Additionally (a sounder
  design than a bare schema guard, per fix-server-notes.md's own reasoning, and I
  independently agree): the negative-seq check is enforced *inside* the adapter
  functions before `DashEvent.parse` is even called, returning `null`/skip rather than
  letting a zod-throw abort the tailer's whole poll batch mid-loop — the schema
  `.min(0)` is retained as defense-in-depth. This is a better fix than the literal
  finding text asked for, not a shortcut.
- **Verdict: RESOLVED.**

---

## Refutation pass (did any fix break something else?)

- **Full server suite, independently re-run:** `pnpm test` → **25 passed (25)**, 4 test
  files, exit clean.
- **Full tracecap suite, independently re-run:** exit code **0**, 51 `[PASS]` lines, no
  failures.
- **Web build, independently re-run:** `tsc -b && vite build` → clean, 1.01s.
- **Server typecheck + build, independently re-run:** both clean (`tsc --noEmit`,
  `tsc -p tsconfig.json`).
- **Did the memory bound evict before emit?** No — read `recordAndEmit`: it calls
  `seqIndex.set(...)` → `pushHistory(state, dashEvent)` → `emit("event", dashEvent)`.
  `pushHistory` always pushes the new event onto the *end* of the array before
  evaluating the `while` eviction loop, and eviction only ever `shift()`s from the
  *front* (oldest) — the just-added event can never be the one evicted in the same
  call. Confirmed structurally, not just by the passing test.
- **Did the SSE dedup drop legitimate distinct events?** No — `sse.test.ts` explicitly
  asserts A's full 500-event backlog and B's live event are *both* present in the
  output alongside the no-duplicate-id check; a dedup bug that over-suppressed would
  fail that count assertion.
- **One residual not flagged in either fix agent's notes, worth naming (not
  blocking):** `sentIds` in `sse.ts` is a per-connection `Set` with no eviction —  it
  grows for the life of one SSE connection, bounded only by how many distinct events
  that connection actually sends (which is itself now bounded by MAX_EVENTS-per-session
  backlog + whatever live volume arrives while connected). This is strictly better than
  pre-fix (no dedup set existed at all) and is the minimum mechanism required for
  correctness within a connection's lifetime — flagging for awareness, not scoring as
  an unresolved finding.
- **Live capture regression check:** this session's own tracecap sink
  (`b3c3c162-...`) grew from 6,569 lines (per fix-capture-notes.md) to **7,260 lines**
  as of this verification, `.offsets.json` well-formed — the M1 fix did not stall or
  corrupt live capture.

No new defects found. No previously-passing behavior broke.

---

## Accepted items — confirmed properly documented

- **Low1 (Grafana loopback-only ≠ current-user-only):** confirmed present in
  `security-findings.md` §3 ("Caveat to name explicitly... a machine with more than one
  local account... acceptable under the stated single-dev-host V1 threat model") and
  echoed in `fix-wave-plan.md`'s severity table (`Low1 | LOW | ... | (accept)`).
  Correctly recorded as an accepted assumption, not silently dropped.
- **POST-V1 deferrals (REST pagination, symlink check):** confirmed present in
  `fix-wave-plan.md`'s "Deferred to POST-V1" section — full REST-paginated backlog
  (perf option c) and `realpathSync` symlink check on artifacts, both with one-line
  rationale each. Matches `security-findings.md` §2's informational note (symlink guard
  "not exploitable under current write model") and `perf-findings.md` Finding 1's own
  characterization of (c) as the cleanest long-term fix but not required for V1.

---

## Summary

| Finding | Severity | Verdict |
|---|---|---|
| C1 | CRITICAL | RESOLVED |
| P1b | P1 | RESOLVED |
| P1a | P1 | RESOLVED |
| M1 | MAJOR | RESOLVED |
| M2 | P1 (named MAJOR) | RESOLVED (8/8 organic confirmation correctly deferred to TRC-006) |
| H1 | HIGH | RESOLVED |
| Med1 | MEDIUM | RESOLVED |
| Med2 | MEDIUM | RESOLVED (working tree); pre-push history scrub documented as a gate for TRC-005 |
| min1 | MINOR | RESOLVED |
| min2 | MINOR | RESOLVED |
| Low1 | LOW | Accepted, documented |
| POST-V1 (REST pagination, symlink check) | — | Accepted, documented |

**Zero unresolved MAJOR/CRITICAL findings. Gate: PASS. Phase 5 (TRC-005) unblocked.**

Independent test-run evidence (all run by the Overseer, not taken from agent
self-reports): server `pnpm test` → 25/25 passed; server `pnpm run typecheck` and
`pnpm run build` → both clean; tracecap `python tests/test_tracecap.py` → exit 0, 51
PASS; web `pnpm run build` → clean; Prometheus (queried live via Grafana proxy) → 1
`claude_code_*` metric series present (`claude_code_token_usage_tokens_total`,
synthetic-labeled), `otlp-deltatocumulative` feature flag confirmed active on the
running process.

**Strongest residual issue (not blocking):** the `sentIds` dedup Set in `sse.ts` has no
eviction for the life of an SSE connection — correctness-necessary, not a new
regression, but worth a note for whoever eventually designs the POST-V1 REST-paginated
backlog (a redesign that changes the connection-lifetime-set assumption should
re-examine this).

## Carried-forward note (out of this gate's scope, flagged for the record)

Working tree currently has an uncommitted modification to
`settings/global/claude-settings.json` (adds DUAL-RUN tracecap hook wiring) and two
untracked docs files (`phase-3/web-notes.md`, `phase-4/fix-server-notes.md`, the
latter's absence was noted in `fix-wave-plan.md`'s outcome section but it exists on
disk now with 191 lines matching the verified code). None of this is part of the
fix-wave commit (`0a4c7ff`)/tip (`a81c688`) under review, and per this task's
instructions I did not edit either settings.json or product code — noting its
existence for whoever handles the working-tree state next, not as a Phase 4 finding.
