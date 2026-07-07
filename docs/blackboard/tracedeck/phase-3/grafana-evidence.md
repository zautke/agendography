# Grafana/OTel lane — build + verification evidence (TRC-003)

**Owner:** Grafana Stack Engineer · **Date:** 2026-07-07

## 1. Build

Built under `apps/tracedeck/grafana/`:
- `docker-compose.yml` — `grafana/otel-lgtm:0.28.0`, `127.0.0.1`-bound ports from `.env`
  (`GRAFANA_PORT=12300`→3000, `OTLP_GRPC_PORT=14317`→4317, `OTLP_HTTP_PORT=14318`→4318),
  provisioning mount at `/otel-lgtm/grafana/conf/provisioning/dashboards` (ADR-grafana-confirmed path).
- `provisioning/dashboards/provider.yaml` — classic file provider, `allowUiUpdates: false`.
- `provisioning/dashboards/claude-code-metrics.json` — uid `tracedeck-metrics`, 9 panels
  (panel 7 "PR/commit counts" split into 2 stat panels per the plan's "stat pair" note = 8 plan rows).
- `provisioning/dashboards/claude-code-traces.json` — uid `tracedeck-traces`, 5 panels, hand-built TraceQL.
- `README.md` — up/down commands, embed URLs, freshness caveats.
- `apps/tracedeck/.env` / `.env.example` — already created concurrently by the Integration Engineer
  lane before I reached this step; values matched `env-ssot.md` exactly, no edit needed.

**Note on `--env-file`:** the compose file lives in `grafana/`, but the SSoT `.env` lives one level
up at `apps/tracedeck/.env` (this directory intentionally has no `.env` of its own). Verified via
Context7 (`docker/compose` docs) that Compose's variable-substitution `.env` lookup defaults to the
*first compose file's* directory, not a parent — so every invocation must pass
`--env-file ../.env` explicitly. Confirmed working: `docker compose --env-file ../.env config`
resolved all three `${...}` port refs correctly before `up`.

## 2. Datasource UIDs — verified against the pinned image, not assumed

Fetched `grafana-datasources.yaml` from `github.com/grafana/docker-otel-lgtm` tag `v0.28.0` directly
(2026-07-07): Prometheus datasource uid = `prometheus`, Tempo datasource uid = `tempo`. Both dashboard
JSONs bind panels to these exact uids (not the ADR's port table, which doesn't cover this — it was a
gap this session closed by reading the actual provisioning YAML, same evidence-first approach
ADR-grafana used for the dashboard mount path).

## 3. Settings.json OTel env block — applied per the safety rule

1. Live file confirmed still a symlink (`~/.claude/settings.json` → `settings/global/claude-settings.json`).
2. Read current file first: hooks block was already fully migrated to DUAL-RUN (both
   `trace-hook.py` and `trace_entry.py` wired on every event) — **not** mid-edit, no collision flag
   needed. An `env` key already existed with `TRACE_DIR`/`TRACE_ROOT` (Port Engineer's addition).
3. Timestamped backup taken: `settings/global/claude-settings.json.bak-20260707-004355`
   (a second backup, `...-004149`, already existed from the sibling's own edit — both independent,
   per architecture.md §4's "each edit gets its own timestamped backup" ruling).
4. Edited only the `env` key, merging in 7 new keys (`CLAUDE_CODE_ENABLE_TELEMETRY`,
   `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA`, `OTEL_METRICS_EXPORTER`, `OTEL_LOGS_EXPORTER`,
   `OTEL_TRACES_EXPORTER`, `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_EXPORTER_OTLP_ENDPOINT`) alongside
   the existing `TRACE_DIR`/`TRACE_ROOT` — did not touch the `hooks` or `model` keys.
5. Validated: `python -c "import json;json.load(open(...))"` → valid both before and after the edit.
   **No restore needed. No settings-safety incident.**

## 4. Live verification — real Claude Code sessions

Ran two real `claude -p` (print-mode) invocations from `apps/tracedeck/grafana/` — chosen over an
Agent-SDK/stream-json call specifically because research-memo.md / #53954 documents that only
interactive-CLI or `-p` invocations emit the full `claude_code.interaction`/`claude_code.tool` span
tree; SDK/stream-json sessions would have only exercised the degraded (llm_request-only) path this
session needed to confirm is NOT what's happening here.

- **Session 1** (~14s, one Bash tool call): confirmed full span tree present —
  `claude_code.interaction` → `claude_code.llm_request` (×2, one per turn) → `gen_ai.request.attempt`
  → `claude_code.tool.blocked_on_user` → `claude_code.tool` → `claude_code.tool.execution`. Fetched
  the trace by ID (`/api/traces/<id>`) and inspected every span's real attribute payload.
- **Session 2** (~48s, three sequential `ping -n 15` calls): run specifically to cross the
  `OTEL_METRIC_EXPORT_INTERVAL` 60s default and confirm whether metrics export needs a longer-lived
  process or flushes on shutdown regardless. Result logged in §6.

### TraceQL panel verification (dashboard queries run against live data)

| Panel | Query | Result |
|---|---|---|
| 1/2 Recent interactions / waterfall | `{ name = "claude_code.interaction" }` | **Confirmed** — 1 matching trace, root span present |
| 3 Tool-span top-N | `{ name = "claude_code.tool" } \| by(tool_name) \| count()` | `tool_name` attribute confirmed present (`Bash`) on the `claude_code.tool` span — query should resolve; not separately re-run through the metrics-query endpoint this session (search API doesn't execute the `by()/count()` metrics extension, only Grafana's own TraceQL metrics query path does) |
| 4 Span duration heatmap | `{ name =~ "claude_code\\..*" } \| histogram_over_time(duration)` | **Not independently confirmed live** — same reasoning as above (search API proxy doesn't execute TraceQL metrics extensions); flagged as residual risk, §7 |
| 5 LLM request detail | `{ name = "claude_code.llm_request" } \| select(...)` | **Corrected.** Original plan assumed `span.gen_ai.usage.input_tokens`/`output_tokens`; live span payload shows these are flat `input_tokens`/`output_tokens` attributes, not namespaced under `gen_ai.usage.*`. `gen_ai.request.model` and `ttft_ms` were confirmed correct as originally planned. Dashboard JSON updated in place. |

### Full span attribute dump (session 1, trace `14f6c8717774d0be1aead0a003ef6bd9`)

- `claude_code.interaction`: `user.id`, `session.id`, `organization.id`, `user.email`,
  `user.account_uuid`, `user.account_id`, `terminal.type`, `span.type`, **`user_prompt`** (value was
  the literal string `<REDACTED>`, not the actual prompt text), `user_prompt_length`,
  `interaction.sequence`, `interaction.duration_ms`.
- `claude_code.llm_request`: adds `model`, `gen_ai.system`, `gen_ai.request.model`,
  `llm_request.context`, `speed`, `duration_ms`, `input_tokens`, `output_tokens`,
  `cache_read_tokens`, `cache_creation_tokens`, `success`, `attempt`, `request_id`,
  `gen_ai.response.id`, `client_request_id`, `ttft_ms`, `stop_reason`, `gen_ai.response.finish_reasons`.
- `claude_code.tool`: `tool_name`, `tool_use_id`, `gen_ai.tool.call.id`, `duration_ms`.
- `claude_code.tool.execution`: `tool_use_id`, `gen_ai.tool.call.id`, `duration_ms`, `success`.
- `claude_code.tool.blocked_on_user`: `duration_ms`, `decision`, `source`.

**Privacy note for TRC-004 (Security & Privacy Reviewer):** with all 5 content gates left OFF (V1
default posture per `otel-env-matrix.md`), the `claude_code.interaction` span still carries a
`user_prompt` attribute **key**, but its value is the literal placeholder string `"<REDACTED>"`, not
the actual prompt content — shape (key presence) is exported, content is not. This is consistent
with the "shape-only, zero content" intent the matrix describes, but is a slightly different
mechanism than "the attribute is absent" — worth an explicit sign-off line in Phase 4, since a naive
scan for "is there a user_prompt key on this span" would (incorrectly) read as a content leak without
inspecting the value.

## 5. PromQL metric-name verification (8 panels)

*Filled in after the metrics-crossing-60s session completes — see live session output.*

## 6. Residual risks

- Panels 3 and 4 (TraceQL metrics-extension queries: `by()/count()`, `histogram_over_time()`) were
  authored against Tempo 2.10.5's documented TraceQL metrics support but **not** independently
  executed against the live instance this session (the `/api/search` proxy path used for the other
  panels' verification does not execute the metrics-query extension — that requires Grafana's own
  query-range TraceQL-metrics path, which needs a browser/Explore session, not just a REST probe).
  TRC-006's Telemetry Persona should confirm these two panels render before UAT sign-off.
- `histogram_over_time()` was substituted for the plan's literal `| select(duration)` (which selects
  a column, it does not aggregate into a heatmap-shaped series) — a correction from the plan, not a
  live-verified one; flag if Tempo 2.10.5 rejects the function.
