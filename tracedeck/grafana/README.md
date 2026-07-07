# tracedeck Grafana/OTel lane (Plane 3)

Supplement to tracecap/legacy file-lane capture: Claude Code's native OTel metrics/traces,
visualized via a single `grafana/otel-lgtm:0.28.0` container (ADR-grafana.md).

Independent lifecycle — not folded into the Hono server or the web dev script (architecture.md §2).

## Up / down

Run from this directory. `--env-file` points at the tracedeck-wide `.env` one level up
(this directory intentionally has no `.env` of its own — single SSoT, `env-ssot.md`):

```
docker compose --env-file ../.env up -d
docker compose --env-file ../.env down
docker compose --env-file ../.env logs -f otel-lgtm
```

Health: `curl http://127.0.0.1:${GRAFANA_PORT}/api/health` should return `{"database": "ok", ...}`
once the container reports healthy (allow ~30-60s cold start — otel-lgtm bootstraps Grafana,
Prometheus, Tempo, Loki, and Pyroscope in one process tree).

## Ports (from `.env`, all `127.0.0.1`-bound, never bare-published)

| Var | Value | Purpose |
|---|---|---|
| `GRAFANA_PORT` | 12300 | Grafana UI / API |
| `OTLP_GRPC_PORT` | 14317 | OTLP gRPC ingest (Claude Code's `OTEL_EXPORTER_OTLP_ENDPOINT`) |
| `OTLP_HTTP_PORT` | 14318 | OTLP HTTP ingest (unused in V1 — gRPC is the chosen protocol) |

Tempo (3200), Prometheus (9090), Pyroscope (4040) are internal-only — not published to the host;
Grafana reaches them over the container's own network. tracedeck never queries them directly.

## Enabling telemetry

The OTLP endpoint only receives data once Claude Code's OTel env block is applied to
`settings/global/claude-settings.json` (symlinked live at `~/.claude/settings.json`) —
see `otel-env-matrix.md` and `architecture.md` §4 (decoupled from hook-migration cutover,
applied at Phase 3 start). That edit is out of this directory's scope; this README only
documents the container side.

## Embed URLs (for the Dashboard UX Architect / Frontend Engineer, `web/src/routes/Grafana.tsx`)

- Full dashboard: `http://localhost:${GRAFANA_PORT}/d/<uid>?orgId=1&kiosk`
- Single panel: `http://localhost:${GRAFANA_PORT}/d-solo/<uid>?orgId=1&panelId=<N>&refresh=5s`
- `<uid>` is one of the two fixed UIDs below — never queried from Grafana's search API at runtime.
- No auth needed in the iframe URL: `GF_AUTH_ANONYMOUS_ENABLED=true` + `..._ORG_ROLE=Viewer`
  makes every route above render read-only with no login prompt, localhost-only.

| Dashboard | UID | File |
|---|---|---|
| Claude Code metrics | `tracedeck-metrics` | `provisioning/dashboards/claude-code-metrics.json` |
| Claude Code traces | `tracedeck-traces` | `provisioning/dashboards/claude-code-traces.json` |

## Freshness caveat — read before calling anything "live"

- **Metrics:** dashboard refresh is `5s` (Grafana's poll floor), but metric *data* only advances
  every `OTEL_METRIC_EXPORT_INTERVAL` (default 60s, left unset/default for V1). Label this
  dashboard "near-real-time (≤60s)", never "live" — the 5s refresh is transport, not data cadence.
- **Traces:** span export interval defaults to 5000ms, closely matching the 5s dashboard poll
  floor — "near-real-time (5s poll)" is accurate here, still never "live" (TraceQL panels re-poll
  on refresh; there is no live-tail streaming).
- **Traces coverage gap (issue #53954, won't-fix):** the traces dashboard's "recent interactions"
  and waterfall drill-in panels are structurally empty for any session invoked via Agent-SDK /
  `stream-json` — only interactive-CLI or `-p` invocations emit the full
  `claude_code.interaction` / `claude_code.tool` span tree. `claude_code.llm_request` (panel 5,
  "LLM request detail") survives regardless of invocation mode. This is expected degradation,
  not a bug — see `docs/blackboard/tracedeck/phase-2/grafana-dashboards-plan.md`.

## Metric-name verification status

Only 2 of the 8 metrics-dashboard panel metric names were primary-source-confirmed at plan time
(`claude_code_cost_usage_USD_total`, `claude_code_token_usage_tokens_total`). The rest were
pattern-derived from the OTel Collector's naming convention. Live verification log:
`docs/blackboard/tracedeck/phase-3/grafana-evidence.md`.
