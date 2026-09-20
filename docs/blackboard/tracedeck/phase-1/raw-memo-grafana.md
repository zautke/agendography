# Raw Memo — Grafana as-code + embedding (gathered 2026-07-06, TRC-001 fieldwork)

## 1. Grafana version + dashboards-as-code
- Current OSS: **13.1.0 (2026-07-01)**; patch trains 13.0.3/12.4.5/12.3.8/11.6.16 (2026-06-23). https://github.com/grafana/grafana/releases
- Classic JSON file provisioning (`provisioning/dashboards/*.yaml` provider `type: file`, `options.path`, `foldersFromFilesStructure`, `updateIntervalSeconds`, `allowUiUpdates`) fully supported/current. https://grafana.com/docs/grafana/latest/administration/provisioning/
- Git Sync GA in Grafana 13 (all editions, 2026-04-20) — needs hosted Git remote; overkill localhost.
- Foundation SDK (Go/TS/Python/PHP/Java) — typed codegen → JSON; public preview; ≥12. Generates, does not render.
- dashboard-linter v0.2.0 (2026-06-18), Prometheus-datasource-only.
- **Recommendation:** classic file provisioning (mount JSON + provider YAML) = SOTA for local compose; deterministic, zero external deps.

## 2. Live vs polling
- Dashboard auto-refresh = polling. Floor `[dashboards] min_refresh_interval = 5s` (lowerable).
- Grafana Live = real WebSocket push (Pub/Sub); `POST /api/live/push/:streamId` Influx line protocol; `[live] max_connections` 100.
- **Loki live tail: Explore only** — logs panels cannot live-stream (grafana#77551 open 2026-07-06). Workaround = `now-1m` + short refresh (poll).
- Tempo TraceQL in panels: queries render; "streaming" = progressive delivery of one query (needs `stream_over_http_enabled: true` + datasource toggle), then completes — not live tail. Panels re-poll on refresh.
- Net: only Grafana Live / streaming datasources push; Prom/Loki/Tempo panels poll.

## 3. Embedding in React (localhost)
- iframe is the ONLY supported external-app path (Grafana embed guide, updated 2026-05-15). No SDK render path, no scenes.
- Keys (verified defaults.ini): `[security] allow_embedding = true` (removes X-Frame-Options deny); `[auth.anonymous] enabled = true`, `org_role = Viewer`.
- Localhost no-auth: allow_embedding + anonymous Viewer → iframe `/d-solo/<uid>/<slug>?orgId=1&panelId=N&refresh=5s` per panel, or `/d/<uid>` full dashboard. Panel embedding + anon = OSS/Enterprise only (NOT Cloud).
- Rename: "Public dashboards" → "Shared dashboards" (v11.5); ini section still `[public_dashboards] enabled`.
- @grafana/scenes (v8.9.5) = inside-Grafana-plugin only; not for standalone React.

## 4. Tempo
- Current v3.0.2 (2026-06-09). 3.0 removed ingesters/compactors for microservices mode (Kafka); **monolithic single-binary mode retained, no Kafka** — the local/docker path. Breaking config from 2.x (drop ingester/compactor sections).
- TraceQL metrics queries GA in 3.0. 2.10 added `span:childCount`, `= nil`.
- metrics_generator: max_cardinality_per_label, service-graph filters, DRAIN span-name sanitization. Needs Prometheus remote_write.
- Minimal single-binary reference: github.com/grafana/tempo/tree/main/example/docker-compose/single-binary — `stream_over_http_enabled: true`, `server.http_listen_port: 3200`, OTLP gRPC :4317/HTTP :4318, `storage.trace.backend: local`, `metrics_generator.processors: [span-metrics, service-graphs, service-graphs-connection-info]`.
- NOTE: otel-lgtm bundles Tempo v2.10.5 (not 3.0) — use the bundled version's config semantics.

## 5. LLM/agent dashboards (importable JSON)
- Claude Code: 25052 (Azure/KQL), 25255 (Prometheus, src rockdarko/claude-code-metrics-prometheus), 24993 (Claude Code Metrics), 24640 (VictoriaStack). Full stacks w/ JSON: NikiforovAll/ccdashboard, acreeger/claude-code-metrics-stack, aygp-dr/claude-code-metrics-lab.
- OTel GenAI semconv: Grafana Cloud "AI Observability" (5 dashboards, OpenLIT metrics) = Cloud only. OpenLIT repo JSONs are SigNoz-flavored. **Gap: no community dashboard keyed to raw gen_ai.* semconv.**
- **Takeaway:** Grafana 13.1 OSS + classic file provisioning in compose; import 25255 for metrics; hand-build Tempo TraceQL trace board; embed per-panel `d-solo` iframe with allow_embedding + anon Viewer; accept 5s poll floor.
