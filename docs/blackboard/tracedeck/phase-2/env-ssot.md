# env-ssot.md — tracedeck V1 complete .env / config Single Source of Truth

Author: TRC-002 Lead Architect. Date 2026-07-07. Status: FROZEN. Location: `apps/tracedeck/.env` (+ `.env.example` committed, values identical except no local-only overrides).

Scope note (deliberate, explicit exception to strict "everything in `.env`"): Claude Code's own OTel behavior toggles cannot be read from `.env` — Claude Code has no `.env`-interpolation mechanism — so they are necessarily owned by `settings/global/claude-settings.json`'s top-level `env` block instead (justified in `otel-env-matrix.md`, ratified in `architecture.md` §4). They are listed in this same table for completeness (one place to see the *entire* config surface) with their consumer marked accordingly — this is not a violation of the SSoT rule, it is the one config class the rule's own mechanism (`.env` interpolation) cannot reach, same as Claude Code's hook wiring itself already lives outside `.env` today.

## 1. Ports (all >10000, all confirmed collision-free against each other)

| Key | Value | Bound as | Consumed by |
|---|---|---|---|
| `TRACEDECK_SERVER_PORT` | `14550` | `127.0.0.1:14550` (Hono: SSE + REST + prod static) | server (listen), web (Vite dev proxy target), Integration `pnpm dev` script |
| `TRACEDECK_WEB_PORT` | `14551` | `127.0.0.1:14551` (Vite dev server only — no prod listener) | web (Vite dev server `server.port`), Integration `pnpm dev` script |
| `GRAFANA_PORT` | `12300` | `127.0.0.1:12300` -> container `3000` | docker-compose (host bind), web (`/grafana` iframe route target) |
| `OTLP_GRPC_PORT` | `14317` | `127.0.0.1:14317` -> container `4317` | docker-compose (host bind); referenced literally inside `OTEL_EXPORTER_OTLP_ENDPOINT` in settings.json's `env` block (no `.env` interpolation available there — kept in sync by construction, see §3 note) |
| `OTLP_HTTP_PORT` | `14318` | `127.0.0.1:14318` -> container `4318` | docker-compose (host bind) — not otherwise consumed in V1 (gRPC is the chosen protocol) |

Internal-only otel-lgtm ports (Tempo `3200`, Prometheus `9090`, Pyroscope `4040`) are **intentionally not published** to the host — Grafana reaches them over the container's internal network; tracedeck never queries them directly. Not `.env` keys.

## 2. Paths (sink roots — two, deliberately distinct, never left to default coincidence)

| Key | Value | Consumed by |
|---|---|---|
| `TRACE_DIR` | `C:\Users\me\.claude\traces` | tracecap (`CLAUDE_HOME`-derived default, made explicit here to guarantee no accidental overlap with `TRACE_ROOT`); server (chokidar watch root #1, adapter `sink:"tracecap"`) |
| `TRACE_ROOT` | `C:\Users\me\.claude-traces` | legacy trace-capture (`trace-capture/lib/config.py`); server (chokidar watch root #2, adapter `sink:"legacy"`) |

Both roots are set explicitly in `.env` — never left to their independent code defaults coinciding — closing the double-writer race the Phase-1 Overseer flagged (unknowns.md #7) at the config layer, reinforcing the ownership-boundary ruling in `architecture.md` §3 item 5.

## 3. Grafana dashboard UIDs (fixed, never runtime-discovered)

| Key | Value | Consumed by |
|---|---|---|
| `GRAFANA_DASH_METRICS_UID` | `tracedeck-metrics` | web (`/grafana` route hardlinks `/d/tracedeck-metrics`); dashboard JSON's own `"uid"` field (hardcoded, must match) |
| `GRAFANA_DASH_TRACES_UID` | `tracedeck-traces` | web (`/grafana` route hardlinks `/d/tracedeck-traces`); dashboard JSON's own `"uid"` field (hardcoded, must match) |

## 4. OTel toggles — owned by `settings/global/claude-settings.json` `env` block, NOT `.env` (see scope note above)

| Key | Value | Consumed by |
|---|---|---|
| `CLAUDE_CODE_ENABLE_TELEMETRY` | `1` | settings.json env block — Claude Code binary, every session on this host |
| `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA` | `1` | settings.json env block — required for trace/span signal specifically |
| `OTEL_METRICS_EXPORTER` | `otlp` | settings.json env block |
| `OTEL_LOGS_EXPORTER` | `otlp` | settings.json env block |
| `OTEL_TRACES_EXPORTER` | `otlp` | settings.json env block |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `grpc` | settings.json env block |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://localhost:14317` | settings.json env block — **literal string, must be kept in sync with `.env`'s `OTLP_GRPC_PORT` by hand**; settings.json has no `.env` interpolation. Flag any future port renumbering as a two-place edit (this table + the literal string), not one. |

Applied at Phase 3 start, decoupled from the hook-migration cutover timing — see `architecture.md` §4 (adjudicated ruling).

### 4a. Content gates — all default OFF for V1 (not `.env` keys; documented here for completeness of the config surface)

| Key | V1 posture | Why |
|---|---|---|
| `OTEL_LOG_USER_PROMPTS` | unset (off) | Plane 1 (tracecap) already captures full-fidelity prompts; no duplication needed |
| `OTEL_LOG_ASSISTANT_RESPONSES` | unset (off) | same reasoning |
| `OTEL_LOG_TOOL_DETAILS` | unset (off) | tool args may carry paths/secrets-in-output |
| `OTEL_LOG_TOOL_CONTENT` | unset (off) | truncates at 60KB even when on — degraded fidelity for a sensitivity cost |
| `OTEL_LOG_RAW_API_BODIES` | unset (off) | widest-surface gate; no V1 feature consumes it |

Security & Privacy Reviewer (TRC-004) owns final ratification of this posture, per otel-env-matrix.md.

### 4b. Export intervals — left at Claude Code defaults, not set anywhere (documented so nobody "helpfully" lowers them)

| Key | Default (unset) | Why left alone |
|---|---|---|
| `OTEL_TRACES_EXPORT_INTERVAL` | 5000ms | matches Grafana's `min_refresh_interval` 5s poll floor — no benefit exporting faster |
| `OTEL_METRIC_EXPORT_INTERVAL` | 60000ms | lowering raises OTLP traffic/cardinality for no UI benefit; metrics dashboard is honestly labeled "near-real-time (<=60s)", not 5s |
| `OTEL_LOGS_EXPORT_INTERVAL` | 5000ms | same reasoning as traces |

## 5. Full key count

**9 `.env` keys, in three groups** (corrected 2026-07-07 — prior wording double-counted "UIDs" confusingly; the enumerated list below was always correct, only the summary sentence needed rewording): **5 ports** (`TRACEDECK_SERVER_PORT`, `TRACEDECK_WEB_PORT`, `GRAFANA_PORT`, `OTLP_GRPC_PORT`, `OTLP_HTTP_PORT`) + **2 sink paths** (`TRACE_DIR`, `TRACE_ROOT`) + **2 fixed Grafana dashboard UIDs** (`GRAFANA_DASH_METRICS_UID`, `GRAFANA_DASH_TRACES_UID`) = 9. Plus, outside `.env` proper: **7 settings.json `env`-block keys** (OTel core toggles) + **5 content-gate keys** (documented, left unset) = **21 total config-surface entries**, fully accounted for, zero left implicit.

`.env.example` (Integration Engineer, Phase 3) must contain all 9 `.env` keys with these exact values (this is a local single-dev-host setup, not a secrets-bearing file — no redaction needed, matching the plan's local-first posture).
