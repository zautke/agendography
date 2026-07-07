# evidence-audit.md — TRC-005 Evidence Auditor (Gatehouse)

Author: Evidence Auditor. Date 2026-07-07. Read-only audit against `C:\Users\me\.agents` (main checkout).
Rule applied throughout: **claim without artifact = gate failure.**

## Item 2 — Live capture flowing, sentinel clean

**Verdict: PASS (independently reproduced).**

`capture-sentinel-log.md` (09:40:00) claims dual-run growth (tracecap +57/20s, legacy +3/15s), no spill
files, valid JSON. I re-ran the same checks myself ~70 minutes later, independent of the sentinel's
numbers:

```
Initial (10:51:06): tracecap=7728 lines, legacy=5679 lines
After 16s (10:51:30): tracecap=7790 lines (+62), legacy=5717 lines (+38)
find .../b3c3c162.../ -name "*.spill*"  -> no output (none found), both sinks
tail -3 events.jsonl | json.loads  -> 3/3 valid JSON, tracecap: 13 fields/line, legacy: 8 fields/line
```

Both sinks growing, no spill files, all sampled lines parse as JSON. Absolute line counts differ from
the sentinel's snapshot (expected — time passed, more events accumulated) but the *shape* of the claim
(both sinks live, growing, clean) reproduces exactly. Dual-run confirmed intact.

## Item 7 — OTel spans in Tempo + metrics

**Verdict: PASS, with one material correction to how "reproduced" should be read.**

- `docker ps`: `tracedeck-otel-lgtm` up, healthy, ports 12300/14317/14318 bound to 127.0.0.1 — matches
  `grafana-evidence.md` build claims.
- **Initial state (before I generated any activity): Tempo had ZERO claude_code spans and Prometheus had
  exactly ONE `claude_code_*` series** (`claude_code_token_usage_tokens_total{model="fix-grafana-synthetic-verify"}`,
  value 4242) — the synthetic point `fix-grafana-notes.md` pushed by hand. `docker inspect` shows the
  container's only volume mount is the read-only dashboards provisioning folder — Tempo/Prometheus/Loki
  data live in the container's writable layer with **no persistence**, and `StartedAt` was
  2026-07-07T16:20:34Z (~32 min before I checked), i.e. the container was recreated during the phase-4
  M2 fix (`docker compose ... up -d --force-recreate`), wiping whatever `grafana-evidence.md` had proven
  earlier that same day. This is **exactly** what `fix-grafana-notes.md` itself documents ("could not be
  completed as specified... zero spans/metrics/logs arrived... pushed one synthetic OTLP metric point")
  — no discrepancy, the notes are honest about this gap.
- **I closed the gap myself** rather than accept the stale claim: ran a real `claude -p "Run the bash
  command 'echo hello-otel-verify'..."` session (full path `/c/Users/me/.local/bin/claude`, since
  `settings/global/claude-settings.json`'s `env` block already carries
  `CLAUDE_CODE_ENABLE_TELEMETRY=1`/`OTEL_TRACES_EXPORTER=otlp`/`OTEL_METRICS_EXPORTER=otlp`/
  `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:14317`/`OTEL_EXPORTER_OTLP_PROTOCOL=grpc`). Exit 0.
  Within ~8s:
  - **Tempo**: `{ name = "claude_code.interaction" }` via `/api/datasources/proxy/uid/tempo/api/search`
    returned a real trace — `traceID dc01d5941d9f8f882e926097d9ddd947`, `rootServiceName: claude-code`,
    `rootTraceName: claude_code.interaction`, 2 spans. **This is the TraceQL claude_code-span
    reproduction the task asked for (spot check c) — confirmed with fresh, organically-generated data,
    not the (now-gone) evidence from earlier today.**
  - **Prometheus**: 4 new organic `claude_code_*` series appeared beyond the synthetic one —
    `claude_code_session_count_total`, `claude_code_token_usage_tokens_total` (input/output/cacheRead/
    cacheCreation, real session_id `caa15220-98b1-...`, model `claude-fable-5`),
    `claude_code_active_time_seconds_total`, `claude_code_cost_usage_USD_total`. **≥1 claude_code_*
    metric present** requirement is exceeded — delta-temporality barrier confirmed removed with live,
    non-synthetic data. Full 8/8 (LOC/PR/commit/code-edit-decision metrics) not exercised — correctly
    scoped by `fix-grafana-notes.md` as activity-dependent, deferred to TRC-006.

**Correction to file going forward:** `grafana-evidence.md`'s "1 matching trace" and `fix-grafana-notes.md`'s
"only synthetic point available" are both **stale** as of this audit — the container recreate between
their writing and now erased that state. Neither doc is wrong about what it observed at the time; a
reader treating either as the *current* state of the container would be wrong. Recommend TRC-006 note
that otel-lgtm has no data volume and is disposable-by-design (`runbook.md` §2 already documents this
for Prometheus/Tempo specifically) — every phase's "confirmed live" claim needs a live re-check, not a
citation of a prior phase's screenshot.

## Reproduced spot checks (rerun myself, not trusting the docs)

| # | Check | Docs claimed | I measured | Match? |
|---|---|---|---|---|
| a | tracecap test run | `run_tests.sh` / `ALL PASSED` implied by phase-3/4 notes | `python tests/test_tracecap.py` (run as the intended stdlib script per `run_tests.sh`, **not** via bare `pytest` — pytest misfires on the file's custom `tmp` fixture and errors all 10 tests with `fixture 'tmp' not found`) → **ALL PASSED, exit 0** | PASS — confirmed, with a note: don't invoke this suite via plain `pytest`; use the documented `run_tests.sh` / direct-script invocation |
| b | E2E latency (append→SSE) | `e2e-smoke.md`: live-path 14-42ms, catch-up burst 390ms-5.1s | Wrote a small streaming client (`sse_latency2.py`), scoped `since` to current `lastSeq` (8294), filtered to `sessionId==b3c3c162...`+`sink==tracecap`. First 4 fresh events arrived in a single batched flush (952-3574ms — same catch-up-shaped artifact as the doc describes), next 4 (seq 8305-8308) landed at **16.3, 16.9, 32.5, 32.5 ms** | PASS — live-path range (16-33ms) sits inside the doc's claimed 14-42ms band |
| c | TraceQL → claude_code span | `grafana-evidence.md`: 1 matching trace (stale, see Item 7) | Fresh `claude -p` session → Tempo `{name="claude_code.interaction"}` → trace `dc01d5941d9f8f882e926097d9ddd947`, 2 spans, `rootServiceName=claude-code` | PASS — reproduced with new live data after the original evidence's container was recreated out from under it |

## Doc/artifact existence audit

All cross-referenced supporting docs exist and are internally consistent — no dangling references found:
`phase-1/research-memo.md`, `phase-2/architecture.md`, `phase-2/contracts/sse-protocol.md`,
`phase-2/env-ssot.md`, `phase-2/otel-env-matrix.md`, `phase-2/task-dag.md` all present. Spot-checked the
`#53954` (Agent-SDK/stream-json span gap) citation in `research-memo.md` line 39 — backed by an actual
`gh api` command/output (`state=closed`, `state_reason=not_planned`), not an unverified claim.
`correctness-findings.md` Finding 3's delta-temporality root cause is backed by a live-container
before/after measurement and a named upstream issue (`anthropics/claude-code#3353`), not asserted.

No claim in any phase-3/phase-4 doc was found citing evidence that doesn't exist. The one real issue is
the Item 7 staleness described above — a property of the container's disposable storage, already
self-documented by the authors, not a fabrication.

## Summary

| Item | Verdict |
|---|---|
| 2 — live capture, sentinel clean | **PASS** |
| 7 — OTel spans in Tempo + metrics | **PASS** (evidence refreshed live; original evidence had gone stale due to a container recreate — expected/documented behavior, not a defect) |
| Spot check (a) tracecap tests | **PASS**, exit 0 |
| Spot check (b) E2E latency | **PASS**, 16-33ms live-path (within claimed 14-42ms) |
| Spot check (c) TraceQL span | **PASS**, reproduced fresh (trace `dc01d5941d9f8f882e926097d9ddd947`) |
| Doc/artifact cross-reference | **PASS** — no dangling references |
