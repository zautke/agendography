# Raw Memo — Claude Code OTel (gathered 2026-07-06, TRC-001 fieldwork)

Sources checked 2026-07-06. Claude Code CLI latest **2.1.202**.

## Env vars (full current list)
Source: https://code.claude.com/docs/en/monitoring-usage
- Core: `CLAUDE_CODE_ENABLE_TELEMETRY=1`; `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1` (alias `ENABLE_ENHANCED_TELEMETRY_BETA`) — required for traces/spans (beta).
- Exporters: `OTEL_METRICS_EXPORTER`/`OTEL_LOGS_EXPORTER`/`OTEL_TRACES_EXPORTER` ∈ console|otlp|prometheus|none (comma-separable).
- Transport: `OTEL_EXPORTER_OTLP_PROTOCOL` (grpc|http/json|http/protobuf), `OTEL_EXPORTER_OTLP_ENDPOINT`, per-signal overrides.
- Auth/TLS: `OTEL_EXPORTER_OTLP_HEADERS`; gRPC mTLS `OTEL_EXPORTER_OTLP_CLIENT_KEY/_CLIENT_CERTIFICATE/_CERTIFICATE`; HTTP mTLS `CLAUDE_CODE_CLIENT_CERT/_CLIENT_KEY/_CLIENT_KEY_PASSPHRASE`, `NODE_EXTRA_CA_CERTS`.
- Intervals: `OTEL_METRIC_EXPORT_INTERVAL` (60000ms), `OTEL_LOGS_EXPORT_INTERVAL` (5000), `OTEL_TRACES_EXPORT_INTERVAL` (5000).
- Content gates (default OFF): `OTEL_LOG_USER_PROMPTS`, `OTEL_LOG_ASSISTANT_RESPONSES` (v2.1.161+), `OTEL_LOG_TOOL_DETAILS`, `OTEL_LOG_TOOL_CONTENT` (needs tracing; 60KB trunc), `OTEL_LOG_RAW_API_BODIES`.
- Cardinality: `OTEL_METRICS_INCLUDE_SESSION_ID` (true), `_INCLUDE_VERSION` (false), `_INCLUDE_ACCOUNT_UUID` (true), `_INCLUDE_ENTRYPOINT` (false), `_INCLUDE_RESOURCE_ATTRIBUTES` (true). Temporality `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE` (delta default).
- Other: `OTEL_RESOURCE_ATTRIBUTES`, `OTEL_SERVICE_NAME` (default claude-code), `CLAUDE_CODE_PROPAGATE_TRACEPARENT=1`.

## Traces/spans — YES, native, beta
Gated behind `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1` + `OTEL_TRACES_EXPORTER=otlp`. Sources: code.claude.com/docs/en/monitoring-usage, code.claude.com/docs/en/agent-sdk/observability (2026-07-06).
Span tree: `claude_code.interaction` (root/turn; child of caller via inbound TRACEPARENT — honored only by Agent SDK / `claude -p`) → `claude_code.llm_request` (model, gen_ai.*, ttft_ms, tokens, stop_reason) + `claude_code.tool` (tool_name, duration_ms, gated file_path/full_command) → `claude_code.tool.blocked_on_user`, `claude_code.tool.execution`. `claude_code.hook` needs `ENABLE_BETA_TRACING_DETAILED=1` + `BETA_TRACING_ENDPOINT`. Subagent spans nest under dispatching Task span (fixed v2.1.149). Bash/PowerShell subprocs inherit TRACEPARENT.
Intro version UNVERIFIED (no explicit CHANGELOG entry); existed by v2.1.98 (2026-04-10). Beta gap: issue #53954 (opened 2026-04-27) — stream-json/SDK mode only emitted `claude_code.llm_request`, missing interaction/tool spans on CLI 2.1.119; SDK docs now claim SDK tracing works — RE-VERIFY on 2.1.202.

## Metrics + events
Metrics (8): claude_code.session.count, .lines_of_code.count (type=added/removed, model attr v2.1.174+), .pull_request.count, .commit.count, .cost.usage (USD est), .token.usage (type=input/output/cacheRead/cacheCreation), .code_edit_tool.decision, .active_time.total (s). Attribution attrs: query_source (main/subagent/auxiliary), effort, speed, agent.name, skill.name, plugin.name, mcp_server.name, mcp_tool.name. Prometheus names: claude_code_token_usage_tokens_total, claude_code_cost_usage_USD_total.
Events (log records, claude_code. prefix): user_prompt, assistant_response (v2.1.161+), tool_result, api_request, api_error, api_refusal, api_request_body/api_response_body (gated), tool_decision, permission_mode_changed, auth, mcp_server_connection, internal_error, plugin_installed/loaded, skill_activated, at_mention, api_retries_exhausted, hook_registered, hook_execution_start/complete, hook_plugin_metrics, compaction, feedback_survey. Correlation: prompt.id (UUID), workflow.run_id/workflow.name (v2.1.202). Std attrs: session.id, organization.id, user.account_uuid, user.email, terminal.type.

## Grafana ingestion (local single-node)
SOTA = `grafana/otel-lgtm` all-in-one. Latest v0.28.0 (2026-05-15). https://github.com/grafana/docker-otel-lgtm. Contents: OTel Collector + Prometheus (NOT Mimir) + Tempo v2.10.5 + Loki + Pyroscope + Grafana + optional OBI. Ports 4317 (gRPC), 4318 (HTTP), 3000 (Grafana), 9090, 3200, 4040. Datasources pre-provisioned. "development, demo, testing" only. For this image: `OTEL_EXPORTER_OTLP_PROTOCOL=grpc` + endpoint :4317.

## Real-world examples
1. ColeMurray/claude-code-otel (457★) — collector→Prom+Loki→Grafana, claude-code-dashboard.json, metrics+logs only, NO Tempo.
2. acreeger/claude-code-metrics-stack — compose, auto-provisioned + prebuilt dashboard.
3. grafana.com dashboards: 25255 "Claude Code Metrics (Prometheus)", 25052 "Claude Code" (Azure/KQL).
4. Blogs: SigNoz (incl traces), Quesma, tcude.net, General Analysis.
Implications: (a) native spans exist but beta — pin CLI, expect churn, test SDK/stream-json vs #53954; (b) otel-lgtm gives Tempo+Loki+Prom+provisioned datasources one container 4317/4318; (c) NO community Tempo trace dashboard — hand-build.
