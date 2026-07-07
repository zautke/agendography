# correctness-findings.md — TRC-004 Correctness Reviewer

Author: Correctness Reviewer (TRC-004). Date 2026-07-07. Adversarial posture: findings, not
praise. Scope: capture + pipeline integrity (tracecap writer/tailer, tracedeck server tailer,
adapter, SSE catch-up/reconnect) plus the named P1 (OTel metrics not reaching Prometheus).
Read-only on product code; two findings below are independently reproduced with throwaway
scripts under the scratchpad dir (not committed, not touching product code).

## Summary

| # | Severity | Area | One-line |
|---|---|---|---|
| 1 | CRITICAL | tracedeck SSE catch-up (`sse.ts`) | Reconnect/multi-session catch-up burst can **duplicate**-deliver an event to the client — proven, not theoretical |
| 2 | MAJOR | tracecap concurrency (`writer.py`, `poacher.py`) | Lock-contended (spilled) events are folded back in with a permanent sentinel `seq:-1`, making them invisible to any resumed/reconnected dashboard client forever |
| 3 | MAJOR (named P1) | Grafana/OTel pipeline | Root-caused: Claude Code's default **delta** metric temporality is rejected by Prometheus's OTLP receiver (cumulative-only, absent an opt-in flag) — concrete one-line fix identified and verified against the live container |
| 4 | MINOR | adapter (`adapter.ts`) | `sessionId: String(env.session_id)` silently coerces a missing/non-string `session_id` to the literal string `"undefined"` instead of surfacing a malformed-record signal |
| 5 | MINOR | schema (`types.ts`) | `DashEvent.seq` is `z.number().int()` with no `.min(0)` — nothing rejects the sentinel `-1` from finding #2, so a corrupt envelope silently passes validation |

Counts: 1 CRITICAL, 2 MAJOR, 2 MINOR.

---

## Finding 1 — CRITICAL: SSE catch-up duplicates events across a multi-session backlog

**File:** `apps/tracedeck/server/src/sse.ts:56-81`

**Mechanism:** On connect, `bufferEvent` is registered on the registry *before* the per-session
backlog loop starts (line 62), specifically so live events arriving mid-catch-up aren't lost
(the comment at line 55-57 says exactly this). The backlog loop then iterates
`registry.listSessions()` and for each session calls `historySince`/`fullHistory`, which reads
a live-mutated array (`state.history` in `sessions.ts`) **at the moment the loop reaches that
session**, not a snapshot taken at connect time.

Consequence: if a live event lands for session **B** while the loop is still streaming session
**A**'s backlog (real on this host — `e2e-smoke.md` §4 records 11 concurrent live sessions, one
with `lastSeq: 10805`, and explicitly describes multi-second backlog replay), that event is:
1. pushed into `state.history` for B (by `recordAndEmit` in `sessions.ts:247-254`) **and** emitted
   — captured into `liveBuffer` because `bufferEvent` is already listening, **and**
2. later included in B's own `historySince`/`fullHistory()` result when the loop finally reaches
   B, because by then it's already sitting in `state.history`.

Both paths flush to the client: the backlog path serves it inline, then the `liveBuffer` flush
(line 78-81, after the entire multi-session loop finishes) serves it *again* — same `seq`, same
SSE `id: tracecap:B:<seq>`, sent twice.

This directly contradicts the stated protocol invariant, `sse-protocol.md` §3.4: "no
protocol-visible seam between replayed and live." It is not a rare edge case — it requires only
(a) ≥2 live sessions at connect time and (b) a live write landing on a not-yet-reached session
during another session's backlog send. Condition (a) is true on this host *right now*.

**Repro (deterministic, no timing luck required):** drove the real, unmodified
`registerSseRoute` export from `sse.ts` against a controlled fake registry (2 sessions, A with
500 backlog events, B with 1) that emits B's event during A's backlog replay — exactly mirroring
what `recordAndEmit` does in the real registry. Script:
`C:\Users\me\AppData\Local\Temp\claude\...\scratchpad\sse-dup-repro.ts` (not in the repo).
Output:
```
Total SSE ids seen for session B: 2 ["tracecap:B:1","tracecap:B:1"]
BUG CONFIRMED: duplicate delivery of session B's event
```
Same `id:` line arrives twice on one SSE connection.

**Impact:** dashboard clients (waterfall/timeline UI) will render duplicate rows/tool-calls for
any session that isn't first in iteration order whenever a live event arrives during another
session's catch-up replay — i.e., routinely, on any host running more than one active session
(this one included).

**Suggested fix:** snapshot each session's backlog cursor at connect time (before the loop
starts) instead of re-reading `state.history` live at iteration time, or make the whole backlog
computation happen up-front (before registering `bufferEvent`) then dedupe/merge against the
buffer by `(sink, sessionId, seq)` before emitting either stream. Simplest: track a
`maxSeqSentPerKey` map as things are written to the client (from either path) and skip anything
already sent.

---

## Finding 2 — MAJOR: spilled (lock-contended) tracecap events get a permanent `seq:-1`, invisible to resumed catch-up

**Files:** `platform/claude/hooks/tracecap/writer.py:108-133`, `poacher.py:146-148`,
`trace_entry.py:71-74`

**Mechanism:** `trace_entry.py` builds the hook envelope with `seq=-1` as an explicit sentinel
when the sink lock can't be acquired within the bounded retry window (`schema.build_hook_envelope(payload, -1, cfg)` at line 73), then calls `sink.append_spill(...)`. This is by design — the
comment says "never hang the hook." The bug is downstream: `Sink.merge_spills()` (`writer.py:120-133`), the *only* place spill files are ever folded back into `events.jsonl` (called once, at
`SessionEnd`, from `poacher.sweep()` — `poacher.py:148`), does:
```python
data = spill.read_text(encoding="utf-8")
if data:
    self.append(data)   # <-- raw text, seq is never rewritten
```
It appends the spilled line(s) **verbatim** — the `seq:-1` sentinel is never replaced with a real
sequence number, and `poacher.sweep()` doesn't even receive `state` as a parameter, so the
session's real seq counter in `.offsets.json` is never advanced to account for the merged lines
either.

**Downstream consequence (tracedeck server):** `tracecapToDashEvent` (`adapter.ts:226`) does
`seq: asNumber(env.seq) ?? 0` — `-1` is a valid number, so it passes through as `seq: -1` on the
`DashEvent`. `sessions.ts:105-109` `historySince` filters `state.history.filter(e => e.seq >
since)`. Any client resuming with a real cursor (0 or higher — the only kind that exists in
practice) will never see this event again after the first full-history send, because `-1 > since`
is false for every realistic `since`. A single stale sentinel also means every *additional*
spilled event in the same session collides on the same SSE id (`tracecap:<sessionId>:-1`).

**Repro (real code, real filesystem, real Windows lock):**
`C:\Users\me\AppData\Local\Temp\claude\...\scratchpad\spill_seq_repro.py` — holds the sink lock in
one context, forces a second `sink.lock()` attempt to fail (mirrors two hook processes racing),
spills that event, does one normal locked+sequenced append, then calls the exact
`poacher.sweep()`-invoked `merge_spills()`. Output:
```
final events.jsonl content:
  line 0: seq=1 event=PreToolUse
  line 1: seq=-1 event=PostToolUse
persisted state seq counter (.offsets.json): 1

BUG CONFIRMED: a spilled (lock-contended) event was folded back into events.jsonl still
carrying its sentinel seq=-1, and the session's real seq counter in .offsets.json is stuck
at 1 -- merge_spills() never reassigns a real seq or advances the counter.
```

**Why this wasn't caught by `test_concurrency`:** that test (20 concurrent processes, all land,
seq 1..20 contiguous) exercises the *lock-acquired* path only — it doesn't force a lock timeout,
so the spill path (and its `merge_spills` reintegration) is untested. `capture-notes.md` A0_6
itself notes "zero `events.spill.*.jsonl` files remaining at any check point ... either the lock
was never contended long enough to force a spill, or any spill that did occur was already folded
back in" — i.e., this exact path was live-observed as *plausibly exercised* but never inspected
for correctness after the fact.

**Impact:** under real lock contention (the parent+subagent-firing-simultaneously scenario this
review was asked to attack), any event that spills is captured to disk (not truly lost) but
becomes permanently unreachable to the dashboard for any client that isn't connected
continuously from before the spill — i.e., effectively lost from the product's perspective for
every realistic reconnect/UAT-persona scenario.

**Suggested fix:** don't sentinel-stamp at spill time; instead, on merge, re-open the session
lock, parse each spilled line, re-stamp with a freshly allocated `state["seq"]` (mutating and
persisting `state` exactly like `tailer.pull_all` does), then append the corrected lines under
the lock. Alternatively (cheaper): have `merge_spills` accept `state` and do the reseq inline
before `self.append(data)`; `poacher.sweep(sink, payload, cfg, state)` would need `state` threaded
in from `trace_entry.py`'s already-loaded (and lock-held, at that point) `state` for SessionEnd's
own hook firing — `SessionEnd` is itself in `TAIL_EVENTS`, so `trace_entry.py` already holds
`state` at the right point before `poacher.sweep()` is called outside the lock. Also worth
tightening independently: `DashEvent.seq` in `types.ts` has no `.min(0)` (see Finding 5) — add it,
so a future occurrence of this class of bug fails loud (zod throw) instead of silently shipping
a permanently-orphaned event.

---

## Finding 3 — MAJOR (named P1): OTel metrics — root cause confirmed, concrete fix identified

**Assigned per `orchestrator-decisions.md` D2.** Verdict: **root cause confirmed**, not merely
re-described. It is a **temporality mismatch**, exactly the Overseer's leading hypothesis, now
verified against the live container rather than inferred.

### Root cause

- Claude Code's OTel metrics exporter defaults to **Delta** aggregation temporality unless
  `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=cumulative` is set. Confirmed current via web
  search against community docs/issue trackers (2026): "Claude Code defaults to Delta temporality;
  setting `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=cumulative` is necessary or short
  sessions vanish before Prometheus scrapes them" — and a GitHub issue,
  `anthropics/claude-code#3353`, tracking `AggregationTemporality` behavior on CC's OTel metrics.
- The live `settings/global/claude-settings.json` `env` block (confirmed by direct read) sets
  `OTEL_METRICS_EXPORTER`, `OTEL_TRACES_EXPORTER`, `OTEL_LOGS_EXPORTER`,
  `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_EXPORTER_OTLP_ENDPOINT` — **but no
  `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE`**. So Claude Code is emitting delta-temporality
  metric points into the collector's `otlp` receiver.
- Read the container's actual (unmounted, image-baked) collector config,
  `/otel-lgtm/otelcol-config.yaml`, directly inside `tracedeck-otel-lgtm`: the `metrics` pipeline
  is `receivers: [otlp, prometheus/collector] -> processors: [batch] -> exporters:
  [otlp_http/metrics]`, target `http://127.0.0.1:9090/api/v1/otlp` (correct endpoint — the
  `otlphttp` exporter appends `/v1/metrics`, matching Prometheus's documented
  `/api/v1/otlp/v1/metrics` OTLP write path). No `deltatocumulative` processor is present.
- Confirmed the bundled Prometheus (3.11.3) is started (`/otel-lgtm/run-prometheus.sh`, read
  directly) with `--web.enable-otlp-receiver` but **not** `--enable-feature=otlp-deltatocumulative`.
  Per Prometheus's own docs (fetched live, 2026-07-07): Prometheus's OTLP receiver only accepts
  **cumulative** temporality unless that experimental flag is set — delta points are otherwise
  rejected/dropped, not silently converted.
- **Direct query evidence, live container**, distinguishing the two metric *sources* sharing the
  one exporter (this is the confirming piece the Overseer's report didn't have — it only saw
  aggregate accepted/failed counts):
  - `otelcol_receiver_accepted_metric_points_total{receiver="otlp",transport="grpc"}` = **26**
    (Claude Code's own OTLP-pushed metrics — delta temporality, unconverted)
  - `otelcol_receiver_accepted_metric_points_total{receiver="prometheus/collector"}` = **1,357,478**
    (the collector's self-scrape of its own `:8888` metrics — Prometheus scrape format is
    inherently cumulative)
  - `otelcol_exporter_sent_metric_points_total{exporter="otlp_http/metrics"}` = **1,357,438** — this
    tracks the self-scrape volume almost exactly (natural scrape-cycle lag accounts for the small
    delta), meaning the self-metrics sail through fine.
  - `otelcol_exporter_send_failed_metric_points_total{exporter="otlp_http/metrics"}` = **66** — this
    is the (retried) failure count attributable to the 26 delta-temporality Claude Code points; **0**
    of the 1.3M+ cumulative self-scrape points fail.
  - This is a clean A/B inside the same exporter/pipeline: cumulative-format points (self-scrape)
    succeed at ~100%; the only points that ever fail are the ones sourced from the native `otlp`
    receiver — i.e., Claude Code's own metrics. This directly explains why traces are fully
    populated (`claude_code.interaction` spans use the same OTLP path but temporality doesn't apply
    to spans) while all 8 `claude_code_*` metric names are absent.

### Fix (either sufficient alone; recommend #1 first)

1. **Collector/Prometheus-side, zero product-code touch (recommended):** in
   `apps/tracedeck/grafana/docker-compose.yml`, add to the `otel-lgtm` service's `environment:`
   block:
   ```yaml
   PROMETHEUS_EXTRA_ARGS: "--enable-feature=otlp-deltatocumulative"
   ```
   `run-prometheus.sh` (baked into the image, read directly) already does
   `read -ra extra_args <<<"${PROMETHEUS_EXTRA_ARGS}"` and appends `"${extra_args[@]}"` to the
   Prometheus invocation — no image or script edit needed, just the compose env var, followed by
   `docker compose --env-file ../.env up -d --force-recreate`. Caveat (from Prometheus's own docs):
   experimental, mutex-guarded (minor perf cost at this volume — irrelevant), and the in-memory
   delta-accumulation state resets on container restart (one-time counter reset per restart,
   acceptable for a local dev stack).
2. **Source-side alternative:** add
   `"OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE": "cumulative"` to the live
   `settings/global/claude-settings.json` `env` block. Avoids the experimental Prometheus flag
   entirely (Claude Code emits natively-cumulative points Prometheus already accepts without
   any feature flag), but touches the safety-gated settings.json SSoT (needs the established
   backup+validate protocol already used for the other `env` edits this phase) and changes
   telemetry behavior host-wide, not just for this stack.

I did not apply either fix — out of remit (read-only on product code / settings.json per this
review's brief). Both are one-line changes; either should turn all 9 metrics-dashboard panels
from "No data" to populated on the next Claude Code session that crosses the metrics export
interval.

---

## Finding 4 — MINOR: `sessionId: String(env.session_id)` silently coerces `undefined`

**Files:** `apps/tracedeck/server/src/adapter.ts:165` (legacy), `:225` (tracecap)

If a malformed/older record is ever missing `session_id` (or has it as `null`), `String(undefined)`
/ `String(null)` produce the literal strings `"undefined"` / `"null"` rather than surfacing a
parse failure. `parseJsonLine`/`parseLegacyLine` already have a "return null, don't throw" policy
for genuinely malformed JSON, but a well-formed JSON object missing this one field slips through
that guard and manufactures a fake session bucket in the dashboard. Low likelihood in the current
pipeline (every writer path stamps `session_id` from the hook payload), but it's a silent-data-
corruption path with no test coverage — worth an explicit `asString(env.session_id) ?? "<unknown>"`
with a rejected/flagged record instead of a coerced string, or a schema-level guard.

## Finding 5 — MINOR: `DashEvent.seq` lacks a `.min(0)` guard

**File:** `apps/tracedeck/server/src/types.ts:41` — `seq: z.number().int()`. Every sibling field
with a similar non-negative-by-construction contract (`AgentLineage.depth`,
`SourceRef.offset/len/lineNo`) has `.min(0)` inline in this same file; `seq` doesn't. This is the
schema-level gap that let Finding 2's `-1` sentinel pass validation silently instead of throwing
where it originates. Recommend `z.number().int().min(0)` to fail loudly the next time a producer
emits a sentinel/placeholder seq.

---

## Notes on what was checked and held up

- `writer.py`'s Windows `msvcrt.locking` port (`_POSIX` branch, byte-range lock at offset 0) is
  correctly bidirectional (acquire/release) and does correctly serialize `append()` +
  `save_state()` — `test_concurrency` (20 processes, contiguous 1..20) plus my own contended-lock
  repro both confirm the *locked* path is sound. The bug is specifically in the *unlocked* spill
  reintegration path (Finding 2).
- `tailer.py`'s partial-line buffering, rewrite/inode-change detection, and lineage-caching
  (agent_id/spawn_depth/parent_tool_use_id cached once per source, never per-line) all read
  correctly against `discover.py`/`schema.py` and match the documented contract.
- `apps/tracedeck/server/src/tailer.ts`'s `FileTailer` (byte-offset partial-line buffer, inode/size
  rewrite detection) is structurally sound and symmetric with the Python tailer's logic — no
  distinct bug found here beyond the fact that its output feeds the same vulnerable
  `historySince`/`liveBuffer` path in Finding 1.
- `adapter.ts`'s worked examples (marker / control / transcript-line / SessionEnd, real fixture
  data) and the legacy 2-file merge-sort (`mergeLegacyEnvelopes`) are correct for
  already-individually-sorted inputs, which is the actual invariant each source file provides
  (each writer appends in increasing seq order) — existing test coverage
  (`test/adapter.test.ts`) already exercises this against real fixture data faithfully; no
  additional defect found there beyond Findings 4-5.
