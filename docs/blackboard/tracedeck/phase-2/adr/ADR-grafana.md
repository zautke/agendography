# ADR-grafana: Plane-3 OTel → Grafana topology (tracedeck V1)

**Status:** Proposed (Signal Architecture Guild, TRC-002) · **Date:** 2026-07-06 · **Owner:** Grafana/OTel Architect

## Context

Deliverable B (plan `use-kb-prime-use-superpowers-tender-twilight.md`, §"B — Grafana OTel lane") requires a Grafana-backed view of Claude Code's native OTel telemetry, embedded in tracedeck. Phase-1 (TRC-001) confirmed the ingestion image, Tempo version, and the embedding mechanism as dated primary-source facts (`phase-1/research-memo.md` §4, `raw-memo-grafana.md`). This ADR locks the deployable topology; it does not re-litigate the ingestion-image choice, only specifies it precisely enough for TRC-003 (Grafana Stack Engineer) to build without further research.

Constraint carried from the plan and from CLAUDE.md project rules: ports >10000 only, config from `.env` SSoT only, localhost-bound only (verbatim Claude Code traces/prompts are sensitive — no external exposure).

## Decision 1 — All-in-one (`grafana/otel-lgtm`) over split stack

**Chosen: `grafana/otel-lgtm:0.28.0`, single container.** Rejected: hand-assembled compose of standalone OTel Collector + Prometheus + Tempo 3.0 (single-binary) + Loki + Grafana as separate services.

Justification, local-dev-scoped:
- One image gives pre-provisioned datasources (Prometheus, Tempo, Loki, Pyroscope all wired to Grafana out of the box) — zero datasource-provisioning YAML to author or maintain.
- One container, one compose service, one lifecycle (`pnpm grafana:up`/`down`) — matches Occam's Razor (CLAUDE.md: "no new abstractions unless they remove real, present complexity"); a 5-service split stack is complexity this program does not need for a single local Windows dev host.
- Standalone Tempo 3.0's headline features (Kafka-mode microservices ingest, horizontal scale) are irrelevant to a single-node local instance — `raw-memo-grafana.md` §4 confirms 3.0's monolithic/single-binary mode is the only mode applicable here anyway, and otel-lgtm already gives that (bundled at 2.10.5).
- Upstream explicitly scopes the image "development, demo, testing" only (`research-memo.md` §4) — this is exactly V1's scope. Re-litigate for any hosted/multi-tenant post-V1 work (out of scope here).

Version skew note (carried from `unknowns.md` #6, not re-resolved here): otel-lgtm v0.28.0 bundles Grafana v13.0.1, not the standalone-latest 13.1.0. Classic file provisioning is stable across this minor-version skew historically; TRC-003 validates the actual provisioned JSON loads cleanly against the real bundled v13.0.1 before shipping (owner: implementation team, per `unknowns.md` #6).

## Decision 2 — docker-compose shape

```yaml
# apps/tracedeck/grafana/docker-compose.yml
services:
  otel-lgtm:
    image: grafana/otel-lgtm:0.28.0
    container_name: tracedeck-otel-lgtm
    ports:
      - "127.0.0.1:${GRAFANA_PORT}:3000"
      - "127.0.0.1:${OTLP_GRPC_PORT}:4317"
      - "127.0.0.1:${OTLP_HTTP_PORT}:4318"
    environment:
      GF_SECURITY_ALLOW_EMBEDDING: "true"
      GF_AUTH_ANONYMOUS_ENABLED: "true"
      GF_AUTH_ANONYMOUS_ORG_ROLE: "Viewer"
    volumes:
      - ./provisioning/dashboards:/otel-lgtm/grafana/conf/provisioning/dashboards:ro
    restart: unless-stopped
```

All host bindings carry the explicit `127.0.0.1:` prefix — never a bare port publish — per the plan's non-negotiable localhost-only rule (verbatim traces are sensitive).

**Provisioning mount path, primary-source-confirmed this session** (resolves the gap flagged in `unknowns.md` #4): fetched `github.com/grafana/docker-otel-lgtm/blob/v0.28.0/docker/Dockerfile` directly (2026-07-06). Lines 135–136:
```
COPY grafana-datasources.yaml /otel-lgtm/grafana/conf/provisioning/datasources/
COPY grafana-dashboards.yaml /otel-lgtm/grafana/conf/provisioning/dashboards/
```
So `/otel-lgtm/grafana/conf/provisioning/dashboards/` (not the stock Grafana image's `/etc/grafana/provisioning/dashboards`) is the correct in-container mount target — confirmed against the actual v0.28.0 Dockerfile, not inferred from the generic Grafana docs. Datasources are already baked in by the image; tracedeck only mounts a dashboards provider, it does not touch datasources.

Ports come from `.env` (see table below) — no port is hardcoded in compose or in this ADR beyond the documented defaults.

## Decision 3 — Provisioning approach: classic file provider + committed JSON

**Chosen:** `provisioning/dashboards/provider.yaml` (`type: file`, `options.path: /otel-lgtm/grafana/conf/provisioning/dashboards`, `allowUiUpdates: false`) + two committed dashboard JSON files, mounted read-only.

**Rejected: Grafana Git Sync** (GA in Grafana 13, per `raw-memo-grafana.md` §1) — requires a hosted Git remote Grafana polls/pushes to; adds a network dependency and a second source of truth (Git remote vs the `.agents` repo itself) for zero benefit on a single local instance where the dashboard JSON already lives in the same repo tracedeck's code does. Classic file provisioning is deterministic (dashboards load identically every container start), has no external dependency, and keeps the dashboard JSON in the same commit/review flow as the rest of tracedeck — one repo, one PR, one source of truth (CLAUDE.md SSoT principle applied to dashboards-as-code, not just env config).

**Rejected: Foundation SDK** (typed codegen, public preview ≥ Grafana 12) — generates JSON, does not provision or render it; would be an extra build step on top of file provisioning, not a replacement for it. No present need for typed dashboard generation at V1's two-dashboard scope.

## Decision 4 — Fixed dashboard UIDs (stable iframe URLs)

| Dashboard | UID | File |
|---|---|---|
| Claude Code metrics | `tracedeck-metrics` | `provisioning/dashboards/claude-code-metrics.json` |
| Claude Code traces | `tracedeck-traces` | `provisioning/dashboards/claude-code-traces.json` |

UIDs are hardcoded in the dashboard JSON `"uid"` field (not left to Grafana's auto-assignment) specifically so tracedeck's iframe route (`web/src/routes/Grafana.tsx`) can hardlink `/d/tracedeck-metrics` and `/d/tracedeck-traces` without a discovery round-trip through Grafana's HTTP API at build or run time. `.env` carries them too (`GRAFANA_DASH_METRICS_UID`, `GRAFANA_DASH_TRACES_UID`) so the frontend route never hardcodes a string Grafana-side content could silently change.

## Port table (`.env` SSoT — this ADR's contribution to the shared table)

| Key | Value | Bound as |
|---|---|---|
| `GRAFANA_PORT` | `12300` | `127.0.0.1:12300` → container `3000` |
| `OTLP_GRPC_PORT` | `14317` | `127.0.0.1:14317` → container `4317` |
| `OTLP_HTTP_PORT` | `14318` | `127.0.0.1:14318` → container `4318` |
| `GRAFANA_DASH_METRICS_UID` | `tracedeck-metrics` | n/a (Grafana dashboard UID, not a port) |
| `GRAFANA_DASH_TRACES_UID` | `tracedeck-traces` | n/a |

All three ports are >10000 (collision-free per project rule) and distinct from `TRACEDECK_SERVER_PORT` (14550) / `TRACEDECK_WEB_PORT` (14551) owned by the Stream Contract / Integration lanes. Tempo (3200), Prometheus (9090), and Pyroscope (4040) — otel-lgtm's other internal ports — are intentionally **not** published to the host; Grafana's own datasource wiring reaches them over the container's internal network, and tracedeck never needs to query Tempo/Prometheus directly (it goes through Grafana's iframe, not the API). This also keeps the published-port surface minimal (fewer localhost listeners = smaller attack surface for the Security Reviewer in Phase 4 to reason about).

## Consequences

- Positive: single lifecycle command, pre-wired datasources, deterministic dashboard load, zero external network dependency, minimal published-port surface.
- Negative / accepted risk: otel-lgtm is upstream-scoped dev/demo/test only — not a decision to revisit for V1, but a hard blocker for any future hosted/shared deployment (explicitly out of scope, `research-memo.md` §8).
- Carried risk (not this ADR's to resolve): #53954 (won't-fix) means Plane 1 span trees are complete only for interactive/`-p`-invoked sessions, not Agent-SDK/stream-json ones (`research-memo.md` §10). The traces dashboard (Decision 4) must be read with that caveat — see `grafana-dashboards-plan.md`.

## Sources

- `github.com/grafana/docker-otel-lgtm/blob/v0.28.0/docker/Dockerfile` — fetched directly 2026-07-06 (provisioning path, this session).
- `phase-1/research-memo.md` §3, §4, §9; `phase-1/raw-memo-grafana.md` §1, §3, §4 (2026-07-06 dated fieldwork, otel-lgtm v0.28.0 pin, Grafana 13.1.0 vs bundled 13.0.1 skew, Git Sync/Foundation SDK scope).
- `phase-1/unknowns.md` #4, #6 (provisioning-path and version-skew gaps this ADR partially resolves / explicitly hands to TRC-003).
