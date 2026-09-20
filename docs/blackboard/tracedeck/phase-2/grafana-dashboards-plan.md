# Grafana dashboard plan — two boards, hand-built where no precedent exists

**Owner:** Grafana/OTel Architect (TRC-002) · **Date:** 2026-07-06 · **For:** TRC-003 Grafana Stack Engineer (build), TRC-006 Telemetry Persona (UAT)

Both dashboards are committed JSON under `apps/tracedeck/grafana/provisioning/dashboards/`, loaded by the classic file provider (ADR-grafana Decision 3), fixed UIDs `tracedeck-metrics` / `tracedeck-traces` (ADR-grafana Decision 4).

## (a) `claude-code-metrics.json` — datasource: Prometheus

Seeded from grafana.com dashboard **25255** ("Claude Code Metrics (Prometheus)", `raw-memo-grafana.md` §5) — that dashboard's panel *concepts* are reused; its exact JSON is not imported verbatim, since our metric names must match this program's `.env`/env-matrix wiring, not 25255's assumed pipeline.

Metric-name confidence: phase-1 fieldwork (`raw-memo-otel.md` §"Metrics + events") directly confirmed two Prometheus names by primary source; the rest follow the OTel Collector's documented dot-to-underscore + unit-suffix + `_total`-for-monotonic-sums conversion but were **not** individually confirmed — TRC-003 must verify each via Grafana Explore's Prometheus metric browser before finalizing PromQL (flagged per row below).

| # | Panel | Viz | Query (PromQL) | Confidence |
|---|---|---|---|---|
| 1 | Cost usage over time | Timeseries | `sum by (model) (rate(claude_code_cost_usage_USD_total[5m]))` | **Confirmed name** (phase-1 primary source) |
| 2 | Token usage by type | Stacked timeseries | `sum by (type) (rate(claude_code_token_usage_tokens_total[5m]))` | **Confirmed name** |
| 3 | Token usage per model | Timeseries | `sum by (model, type) (rate(claude_code_token_usage_tokens_total[5m]))` | Confirmed name, model label presence pattern-derived — verify `model` is an actual label on this series in Phase 3 |
| 4 | Session count | Stat | `sum(increase(claude_code_session_count_total[1h]))` | Pattern-derived — verify exact name |
| 5 | Active time total | Stat | `sum(increase(claude_code_active_time_total_seconds_total[1h]))` | Pattern-derived, lowest confidence (double "total" in source metric name makes the Prometheus suffix ambiguous) — verify exact name first |
| 6 | Lines of code added/removed | Timeseries (split by `type`) | `sum by (type) (rate(claude_code_lines_of_code_count_total[5m]))` | Pattern-derived — verify; `model` attr only present v2.1.174+ (CLI pinned 2.1.202, so present) |
| 7 | PR / commit counts | Stat pair | `sum(increase(claude_code_pull_request_count_total[24h]))`, `sum(increase(claude_code_commit_count_total[24h]))` | Pattern-derived — verify |
| 8 | Code-edit tool decisions | Bar gauge by `decision` | `sum by (decision) (increase(claude_code_code_edit_tool_decision_total[1h]))` | Pattern-derived — verify |

Panel refresh: `refresh=5s` set at dashboard level (Grafana's poll floor, `raw-memo-grafana.md` §2) — **but** be explicit in the panel/dashboard description text that metric *data* only advances at `OTEL_METRIC_EXPORT_INTERVAL`'s default 60s (`otel-env-matrix.md`), so the 5s poll is honest about the transport, not the underlying data freshness. Label this dashboard "near-real-time (≤60s)" in its description field, not "live" — avoids TRC-006 Telemetry Persona flagging a false-live claim.

## (b) `claude-code-traces.json` — datasource: Tempo (TraceQL), hand-built

No community dashboard exists keyed to raw `gen_ai.*` semconv or to Claude Code's span names (`research-memo.md` §4/§7, confirmed gap) — every panel below is authored from scratch against the span tree documented in `raw-memo-otel.md` §"Traces/spans": `claude_code.interaction` → `claude_code.llm_request` + `claude_code.tool` → `.tool.blocked_on_user` / `.tool.execution`.

| # | Panel | Viz | Query (TraceQL) | Notes |
|---|---|---|---|---|
| 1 | Recent interactions | Table (traces panel) | `{ name = "claude_code.interaction" }` | Table view of the traces-panel gives trace ID, root span name, duration, start time, service — row click drills into the native Tempo waterfall view (no separate "waterfall panel" needed; Grafana's traces panel provides this natively when clicked) |
| 2 | Trace waterfall drill-in | Traces panel (full trace view) | Same query as #1; drill-in is Grafana's built-in per-trace-ID view, not a second query | Satisfies the task brief's "waterfall drill-in via the traces-panel" requirement without hand-rolling a waterfall in Grafana (tracedeck's own frontend hand-rolls its waterfall per `research-memo.md` §6 — that is a *different*, file-lane waterfall over tracecap's PreToolUse/PostToolUse pairs, not this one) |
| 3 | Tool-span top-N by call count | Bar chart / table | `{ name = "claude_code.tool" } \| by(tool_name) \| count()` | Surfaces which tools dominate a session; `tool_name` attribute per `raw-memo-otel.md` span-tree note |
| 4 | Span duration distribution | Heatmap or histogram | `{ name =~ "claude_code\\..*" } \| select(duration)` | One panel across all `claude_code.*` span kinds; use to spot slow LLM calls vs slow tool calls at a glance |
| 5 | LLM request detail | Table | `{ name = "claude_code.llm_request" } \| select(span.gen_ai.request.model, span.ttft_ms, span.gen_ai.usage.input_tokens, span.gen_ai.usage.output_tokens)` | Exact `gen_ai.*` attribute key names carried over from `raw-memo-otel.md` — TRC-003 confirms exact attribute keys against a real emitted span before finalizing column bindings (attribute-key spelling was documented but not independently re-verified against a live span payload this phase) |

**Program-critical caveat, repeated here because it directly gates this dashboard's interpretation (not just the ADR):** issue #53954 is closed `not_planned` (won't-fix) — sessions launched via Agent-SDK/stream-json emit `claude_code.llm_request` spans only; `claude_code.interaction`/`claude_code.tool` are structurally absent for those sessions (`research-memo.md` §3, §10). Panel #1's "recent interactions" table and panel #2's waterfall drill-in will show **nothing** for Agent-SDK/stream-json–invoked sessions — only for direct interactive-CLI or `-p` invocations. Panel #5 (llm_request table) works regardless of invocation mode, since that span survives in both cases. TRC-006's Telemetry Persona should specifically test one of each invocation mode against this dashboard during UAT and confirm the degradation matches this documented expectation rather than treating it as a bug.

Same refresh-floor honesty rule as (a): TraceQL panels re-poll on refresh (`stream_over_http_enabled` gives progressive delivery of one query, not live tail — `raw-memo-grafana.md` §2); label as "near-real-time (5s poll)", never "live", consistent with `OTEL_TRACES_EXPORT_INTERVAL`'s 5000ms default (`otel-env-matrix.md`) which is actually close enough to justify the 5s dashboard refresh floor here (unlike the metrics board's 60s data cadence vs 5s poll mismatch above).

## iframe embed route contract (for Dashboard UX Architect / Frontend Engineer)

- Full dashboard: `GET http://localhost:${GRAFANA_PORT}/d/<uid>?orgId=1&kiosk` — used for tracedeck's `/grafana` route's primary view. `kiosk` mode strips Grafana's own nav chrome so it reads as embedded, not a nested app.
- Single panel: `GET http://localhost:${GRAFANA_PORT}/d-solo/<uid>?orgId=1&panelId=<N>&refresh=5s` — used wherever tracedeck wants one metric/trace panel inline (e.g. a cost/token strip on the session list, if UX plan calls for it).
- `<uid>` is always one of the two fixed UIDs (`tracedeck-metrics`, `tracedeck-traces`) from `.env` (`GRAFANA_DASH_METRICS_UID`/`GRAFANA_DASH_TRACES_UID`) — never queried from Grafana's search API at runtime.
- Auth: none needed in the iframe URL — `GF_AUTH_ANONYMOUS_ENABLED=true` + `GF_AUTH_ANONYMOUS_ORG_ROLE=Viewer` (ADR-grafana Decision 2) makes every route above render read-only with no login prompt, localhost-only.
- `refresh=5s` on both routes is the honest ceiling (Grafana's `min_refresh_interval` floor, `raw-memo-grafana.md` §2) — do not attempt to set it lower; do not label either embedded view as "live" in tracedeck's own UI copy, only "near-real-time."

## Cross-reference

- Port/UID values: `ADR-grafana.md` port table (this same phase-2 output).
- Env enabling these metrics/traces to exist at all: `otel-env-matrix.md` (this same phase-2 output).
- File-lane (tracecap) waterfall is a separate, unrelated hand-rolled component in tracedeck's own frontend — do not conflate with panel #2 above.
