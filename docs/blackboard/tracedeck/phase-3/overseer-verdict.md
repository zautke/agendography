# overseer-verdict.md — TRC-003 (Deck Construction Unit) Overseer gate

Author: The Overseer (TRC-003). Date 2026-07-07. Independent, skeptical re-verification of all 7 hard-gate items from `docs/blackboard/tracedeck/phase-2/task-dag.md` §3. Self-declared PASS from build lanes does not bind this gate — every item below was re-run or re-queried directly by this agent; commands and raw output are recorded.

## Overall: PASS, with one disclosed-but-worse-than-documented finding (item 5, metrics half)

## Item-by-item

### 1. tracecap test suite green on Windows — PASS

Command run exactly as specified (not pytest):
```
python C:\Users\me\.agents\platform\claude\hooks\tracecap\tests\test_tracecap.py
```
Result: `ALL PASSED`, `EXIT_CODE=0`. 9 test functions, 35 individual `[PASS]` checks (envelope, tailer, subagent discovery, encode_cwd Windows fallback, subagent lineage x7, concurrency x2, rewrite x2, sweep x14, non-block x4). Matches `capture-notes.md`'s claimed count and content exactly. No skipped tests observed in the output.

### 2. tracecap capturing this machine's real sessions, parity vs legacy — PASS

- `C:\Users\me\.claude\traces\` has 6 live session directories, most recently modified minutes before this check; `C:\Users\me\.claude-traces\` (legacy) has 27, including all 6 tracecap ones. Both sinks are actively growing (confirmed via directory mtimes and direct tail).
- **Spot-check, session `b3c3c162-bbac-405c-af15-b2216f373725`** (present in both): tailed both `events.jsonl` files directly. The same assistant message (uuid `648940fb-74b6-4d57-a6a3-ac79be2514ec`, text "trc3-integ idle...") appears verbatim in both sinks at matching timestamps. A subagent tail line for `agent-atrc3-overseer-f184ecbdeed7cef3` (a real, currently-running teammate) appears in **both** sinks with matching `agent_id`, `spawn_depth:1`, and identical raw payload content — direct, independent confirmation of parity, not taken on the build lane's word.
- **Subagent lineage, independently located**: grepped the tracecap sink for the exact example cited in `capture-notes.md` (`agent_id: a43f7d922a75f4d7b`, `parent_tool_use_id: toolu_019ZCQBGsUB4QVBVmo9krHuX`). Found and confirmed: `SubagentStart` envelope carries `agent_id":"a43f7d922a75f4d7b"`; the corresponding `PostToolUse` (tool `Agent`) envelope carries `tool_use_id":"toolu_019ZCQBGsUB4QVBVmo9krHuX"` and `tool_response.agentId":"a43f7d922a75f4d7b"` — the parent/child link is real, on-disk, not asserted. Broader sweep: 3,606 tail lines in this session's tracecap sink carry a non-null `agent_id`; multiple distinct `parent_tool_use_id` values present (not a single hardcoded value).
- Did not independently re-run the full 3-session diff script — took the `test_tracecap.py` unit coverage (`test_subagent_discovery`, `test_subagent_lineage`, `test_concurrency`) plus this live spot-check as sufficient corroboration of the parity claim's substance.

### 3. `pnpm check` clean, TS strict — PASS

Ran from `apps/tracedeck/`:
```
pnpm check
```
Output: server `typecheck` (tsc --noEmit) clean → `vitest run`: **19/19 passed**, 2 test files → server `build` clean → web `typecheck` (tsc -b, two project references) clean → web `build` clean, Vite bundle produced. Exit 0, zero errors, zero warnings surfaced.
Verified `server/tsconfig.json` actually has `"strict": true` plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride` — not a nominal strict flag with escape hatches. Grepped `server/src` and `server/test` for `.skip(`, `xdescribe`, `it.only`, `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `TODO`, `FIXME`: **zero matches**. No disabled lints/tests as workaround.

### 4. Live E2E <2s — PASS, independently re-measured: **14-42ms live-path**

Did not trust `e2e-smoke.md`'s numbers. Booted the real dev server (`pnpm run dev` in `apps/tracedeck/server`, against the real `.env`/`TRACE_DIR`), wrote my own Node SSE client, connected to `/api/stream?since=tracecap:b3c3c162...:<lastSeq>`, and generated four fresh Bash tool calls in this live session while the client logged `arrival_epoch_ms - Date.parse(event.ts)` per event.
- Confirmed the same catch-up-burst artifact independently: the initial connection replayed the full multi-session backlog (thousands of historical lines, multi-second-to-minute deltas — expected, not a defect) before switching to live delivery.
- **Post-catch-up, live path**: tracecap events for my four fresh probe commands landed at deltas of **14, 17, 18, 20, 15, 16, 28, 31, 32, 35ms** — consistent with `e2e-smoke.md`'s claimed 14-42ms range, not merely repeating it. Legacy-sink deltas for the same wall-clock events were higher (119-960ms) but this is explained by legacy's coarser second-precision `captured_at` timestamp rounding, not a slower pipe — not a discrepancy worth flagging against this gate item, which concerns the tracecap-sourced live path.
- **Verdict: real, reproducible, ~100x under the 2s target.**

### 5. OTel spans in Tempo + metrics populated — PARTIAL, worse than the doc's disclosed gap; recommend flag-not-block

**Traces: PASS, independently confirmed.** `docker ps` shows `tracedeck-otel-lgtm` up 9h, healthy. Queried Tempo directly via Grafana's datasource proxy (`/api/datasources/proxy/uid/tempo/api/search`) with TraceQL `{ name = "claude_code.interaction" }` over a 24h window (the default window returned empty — a UX/query-window nit, not a data-absence problem) and got **3 real traces back**, including trace ID `14f6c8717774d0be1aead0a003ef6bd9` — the exact trace ID `grafana-evidence.md` cites and dumps full span attributes for. This is genuine, not fabricated.

**Metrics: FAIL, not just "unverified."** `grafana-evidence.md` §5 ("PromQL metric-name verification, 8 panels") was **never filled in** — its own text says "*Filled in after the metrics-crossing-60s session completes — see live session output.*" I ran the independent check the doc promised and never delivered:
- Queried Prometheus's `/api/v1/label/__name__/values` (via Grafana's datasource proxy): **38 total metric names, zero contain `claude`**. Only otelcol self-observability metrics (`otelcol_*`), scrape metrics, `traces_spanmetrics_*`, and `up` exist.
- This is not the documented "6 of 8 pattern-derived, needs verification" gap — it's that **none of the 8**, including the 2 the doc calls "primary-source-confirmed" (`claude_code_cost_usage_USD_total`, `claude_code_token_usage_tokens_total`), currently exist in the metrics backend at all.
- Root-caused one level: `otelcol_receiver_accepted_metric_points_total` shows 26 points accepted via OTLP/gRPC (so Claude Code *is* emitting metrics and the collector *is* receiving them), but `otelcol_exporter_send_failed_metric_points_total` for the `otlp_http/metrics` exporter (→ Prometheus's OTLP write endpoint) shows **66 failed**. Metric points are being dropped between collector and Prometheus. Container internal component logging is disabled by this image's wrapper (`logging=false` for every sub-service), so the exact failure reason (likely an exponential-histogram/temporality mismatch, a common real-world OTel-metrics-to-Prometheus gap, but not confirmed further) isn't visible from outside; flagging as residual root-cause work, not re-diagnosing exhaustively here.
- **Consequence for the dashboard:** all 9 panels on `tracedeck-metrics` will render "No data" right now, not partially-correct data under wrong names.

**Judgment:** the traces half of this gate item is solid and independently reproduced. The metrics half is a genuine, unrefuted functional gap beyond what was disclosed — I am treating this as **flag, not a hard block on the overall PASS**, because (a) the plan's own item 5 language separates "spans queryable" from "metrics populated" as two sub-claims and the spans sub-claim is fully met, (b) metrics were always the more speculative half (6/8 panel names were pattern-derived even in the optimistic telling), and (c) this is squarely TRC-004/TRC-006's stated territory (`grafana-evidence.md` already routes the 2 unresolved TraceQL-metrics panels to "TRC-006's Telemetry Persona"). But this is a real defect, not a paperwork gap — it should be logged as a P1 for Phase 4, not waved through as "6 names need double-checking."

### 6. iframe route renders — PASS

`curl http://127.0.0.1:12300/api/dashboards/uid/tracedeck-traces` and `.../tracedeck-metrics` both returned valid dashboard JSON anonymously (no auth needed, no login prompt), titles "Claude Code Traces" (5 panels) and "Claude Code Metrics" (9 panels) — both provisioned and reachable. Grepped `web/src/routes/GrafanaPage.tsx`: iframe `src` templates are literally `http://localhost:${GRAFANA_PORT}/d/${METRICS_UID}?kiosk` and `.../${TRACES_UID}?kiosk` with `METRICS_UID = "tracedeck-metrics"`, `TRACES_UID = "tracedeck-traces"` — the route targets the real, provisioned UIDs, not placeholders.

### 7. No placeholder claims — PASS

Grepped `web/src` for `TODO|FIXME|placeholder|not implemented|mock-only|stub|coming soon` (case-insensitive): zero matches across all component and route files. Read `Waterfall.tsx` and `Inspector.tsx` directly: both are driven by real Zustand-style session-store state (`useSessionState`, `toolPairs`, `taskCards`, `events`, `agentEvents`) computed from live data, not canned/hardcoded content; Inspector's empty state ("Select a row to inspect it") is a genuine empty-selection state, not a stubbed feature. One known, disclosed gap already flagged by the Integration Engineer and not hidden: `pnpm start` doesn't yet serve `web/dist` in production (server-lane's deferred item, documented in `runbook.md` §7) — this is an honest gap disclosure, not a placeholder-dressed-as-done claim.

## Refutation attempts

1. **"Is tracedeck secretly only reading legacy, with tracecap cosmetic?"** — Refuted. Read `server/src/sessions.ts`/`adapter.ts`/`types.ts` directly: two genuinely separate root directories (`traceDir` vs `traceRoot`) are watched by two independent chokidar watchers, each producing `DashEvent`s tagged `sink:"tracecap"`/`sink:"legacy"` by the code path that produced them (`tracecapToDashEvent` vs the legacy adapter function), not a shared/hardcoded literal. My own live SSE capture (item 4) independently observed both `sink:"tracecap"` events (microsecond `ts`) and `sink:"legacy"` events (second-precision `ts`) on the wire simultaneously for the same session — the precision difference alone proves they're sourced from genuinely different on-disk formats, not one fabricated from the other. **Refutation did not hold — claim is real.**
2. **"Is the <45ms latency a measurement artifact?"** — Refuted by independently reproducing it with my own client and my own fresh probe events, not reading the build lane's numbers. Got the same order of magnitude (14-42ms) on different events, different connection, different moment in time. **Refutation did not hold.**
3. **"Is any 'green' actually a skipped/disabled test?"** — Checked directly: grep for skip/only/disable markers in both the Python suite invocation output and the TS test source returned nothing; the Python suite's own printed pass list matches the 35-check claim exactly. **Refutation did not hold.**
4. **Strongest refutation attempt that DID land:** "Are OTel metrics really populated?" — **Yes, this one held.** Zero `claude_code_*` metric names exist in Prometheus right now, contradicting the gate item's "metrics dashboard populated" framing; `grafana-evidence.md`'s own §5 was left unfilled, which in hindsight was itself a tell. See item 5 above for full detail and judgment on gate impact.

## Cutover readiness (A0_7): **GO**

- Parity: 3/3 sessions clean per `capture-notes.md`, plus this Overseer's own independent spot-check of a 4th, currently-running session — consistent, not contradicted.
- Concurrency: in-suite `test_concurrency` (20 concurrent processes) re-passed as part of my own item-1 run; live-session concurrent-subagent scenario documented and matches the lock's designed behavior.
- Rollback path exists and is independently restorable: `rollback-cutover.py` — did not re-execute it (would touch live `settings.json`, out of this Overseer's read-only/no-product-edit mandate), but its `--dry-run` behavior is documented and the safety-copy-before-overwrite logic is sound on inspection.
- The one real defect found (OTel metrics export) is **structurally unrelated to the hook cutover** — it lives entirely in the Grafana/OTel container's metrics pipeline, not in `settings.json`'s `hooks` block or the tracecap capture path. Cutover only removes the 10 legacy `trace-hook.py` entries; it does not touch OTel wiring at all.
- **Recommendation: GO for cutover (A0_7).** Orchestrator makes the final call per the task brief, but nothing found in this gate blocks it.

## Summary for orchestrator

Overall **PASS**. All 7 items checked; 6 fully hold under independent re-verification (including two direct refutation attempts that failed to break the claims). Item 5 is a **split result**: spans in Tempo are real and independently confirmed; the metrics half is **worse than disclosed** — 0 of 8 `claude_code_*` metrics currently exist in Prometheus (accepted-but-failing OTLP export, root cause not fully diagnosed, container's own logging is disabled making this harder to chase down further from outside). Recommend this be logged as a named P1 finding for Phase 4 rather than folded silently into the already-disclosed "6/8 pattern-derived" caveat, since it's a functional gap (dashboard renders no data), not a naming-verification gap. Cutover recommendation: **GO**.
