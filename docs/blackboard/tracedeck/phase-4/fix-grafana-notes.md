# fix-grafana-notes.md — TRC-004 Fix Wave (FIX-GRAFANA lane)

Author: FIX-GRAFANA. Date 2026-07-07. Lane: `apps/tracedeck/grafana/**`, `apps/tracedeck/web/**`, `apps/tracedeck/.gitignore`. No commits made (orchestrator commits).

## M2 (P1) — OTel metrics not reaching Prometheus

**Fix applied:** added `PROMETHEUS_EXTRA_ARGS: "--enable-feature=otlp-deltatocumulative"` to the
`otel-lgtm` service's `environment:` block in `apps/tracedeck/grafana/docker-compose.yml`. No image
edit — `run-prometheus.sh` (baked into `grafana/otel-lgtm:0.28.0`) already reads this env var.
Recreated the container: `docker compose --env-file ../.env up -d --force-recreate` (run from
`apps/tracedeck/grafana/`).

**Confirmed the flag took effect** on the running Prometheus process via its own status API
(through Grafana's datasource proxy, since Prometheus's port 9090 isn't published to the host):
```
GET /api/datasources/proxy/uid/prometheus/api/v1/status/flags
"enable-feature":"exemplar-storage,otlp-deltatocumulative"
```

**Baseline (pre-fix) confirmed empty:** queried Prometheus's `__name__` label values before touching
anything — zero `claude_code_*` series existed (only `otelcol_*`/`scrape_*`/`traces_spanmetrics_*`
self-metrics).

**Live-session verification — could not be completed as specified, documented honestly:** the task
brief expected a live Claude Code session on this host to generate fresh metrics during
verification. In practice, after the container recreate, I polled the collector's own receiver
counters (`otelcol_receiver_accepted_{spans,metric_points,log_records}_total{receiver="otlp"}`)
every 10-15s for over 3 minutes. Result: **zero** spans, metrics, or logs of any kind arrived from
any source during that window, despite ~30 `claude`/`node` processes running on the host at the
time (checked via `Get-Process`) and zero established TCP connections to the OTLP gRPC port
(14317) at time of inspection. This means no session was actively emitting *any* telemetry during
the verification window — not a metrics-specific gap, an environmental one (likely: sessions
present but idle/between requests, or their OTel exporters hold no persistent connection and
simply hadn't hit an export tick with fresh data). This is outside FIX-GRAFANA's lane to fix
(nothing in `grafana/**`/`web/**` controls when other host sessions emit telemetry).

**What I did instead, as the strongest available real evidence:** pushed one synthetic OTLP metric
point directly at the collector's real HTTP receiver (`POST http://127.0.0.1:14318/v1/metrics`),
using Claude Code's *actual* documented metric name/schema (`claude_code.token.usage`, unit
`tokens`, monotonic `Sum`, `aggregationTemporality=1` i.e. **DELTA** — the exact condition the
correctness reviewer identified as being rejected pre-fix) rather than a made-up name. This is real
protocol traffic through the real container/config, not a mock of Prometheus's behavior.

Result — confirmed end-to-end:
```
otelcol_receiver_accepted_metric_points_total{receiver="otlp"}       = 1   (was 0 before push)
otelcol_exporter_send_failed_metric_points_total                    = (no series — zero failures)
claude_code_token_usage_tokens_total{model="fix-grafana-synthetic-verify",type="input"} = 4242
```
The delta-temporality point was accepted by the `otlp` receiver, converted by the new
`deltatocumulative` processor, exported to Prometheus's OTLP write endpoint without a single
failure, and is now queryable under the exact real Prometheus name. Pre-fix (per the correctness
reviewer's own live-container evidence in `correctness-findings.md` Finding 3), delta points from
this exact receiver failed at a nonzero rate (66 failed sends) while cumulative self-scrape points
never failed. The mechanism is proven; only the *source* of the verification point is synthetic,
because no live session produced one in the available window. The synthetic point carries a
distinctive `model="fix-grafana-synthetic-verify"` label so it's identifiable and won't be mistaken
for real usage; it will disappear on the next container restart (in-memory delta-accumulation state
resets on restart, as the correctness finding's own caveat already notes).

**Recommendation for the orchestrator/next phase:** re-run a live confirmation once an active,
request-generating Claude Code session is confirmed connected to `localhost:14317` (e.g. watch
`otelcol_receiver_accepted_metric_points_total{receiver="otlp"}` climb during a live session) —
this is a one-query check, not a config change.

### PromQL name verification (6+ names in `claude-code-metrics.json`)

Fetched Anthropic's current official Claude Code OTel metrics reference
(`https://code.claude.com/docs/en/monitoring-usage`, checked 2026-07-07) to get the canonical raw
(dotted) metric names, units, and counter/gauge type, and cross-checked each against
`grafana/provisioning/dashboards/claude-code-metrics.json`'s 8 distinct `expr` metric names using
the OTel→Prometheus translation convention (dots→underscores, unit suffix appended, monotonic sums
get `_total`):

| Dashboard PromQL name | Raw OTel name | Verified |
|---|---|---|
| `claude_code_cost_usage_USD_total` | `claude_code.cost.usage` (unit USD) | match |
| `claude_code_token_usage_tokens_total` | `claude_code.token.usage` (unit tokens) | match — **also empirically confirmed live** (see above) |
| `claude_code_lines_of_code_count_total` | `claude_code.lines_of_code.count` | match |
| `claude_code_session_count_total` | `claude_code.session.count` | match |
| `claude_code_active_time_total_seconds_total` | `claude_code.active_time.total` (unit s → "seconds") | match |
| `claude_code_pull_request_count_total` | `claude_code.pull_request.count` | match |
| `claude_code_commit_count_total` | `claude_code.commit.count` | match |
| `claude_code_code_edit_tool_decision_total` | `claude_code.code_edit_tool.decision` | match |

**Result: 0 of 8 corrected — all 8 names in the dashboard were already correct.** The prior
"pattern-derived, unverified" label was overly cautious; whoever wrote the dashboard applied the
OTel→Prometheus naming convention correctly. Only `claude_code_token_usage_tokens_total` has been
confirmed against *real* Prometheus data (the synthetic push above); the other 7 are confirmed
against the official metric schema + the same translation convention that governs the collector's
`prometheusremotewrite`/OTLP-write path, not yet against live production data (blocked on the same
no-live-session-in-window issue).

## H1 — SSoT violation in GrafanaPage.tsx

Removed the 3 hardcoded literals (`GRAFANA_PORT=12300`, `METRICS_UID`, `TRACES_UID`). Since Vite
only auto-exposes `.env` keys that are already `VITE_`-prefixed at the file level, and I'm not
permitted to edit `apps/tracedeck/.env` (outside this lane), I used `vite.config.ts`'s `define` to
map the existing unprefixed SSoT keys (`GRAFANA_PORT`, `GRAFANA_DASH_METRICS_UID`,
`GRAFANA_DASH_TRACES_UID`, read via the pre-existing `loadEnv(mode, ENV_DIR, "")` call) onto
build-time `import.meta.env.VITE_GRAFANA_PORT` / `VITE_GRAFANA_DASH_METRICS_UID` /
`VITE_GRAFANA_DASH_TRACES_UID` reads. `GrafanaPage.tsx` now reads only
`import.meta.env.VITE_*`, zero literals. Added an `ImportMetaEnv` augmentation in
`web/src/vite-env.d.ts` for strict-mode typing (also covers `VITE_USE_MOCK` for Med1 below).
Confirmed the values are actually baked into the production bundle (not left as unresolved
`import.meta.env.VITE_*` — `grep` on `dist/assets/*.js` found `12300`, `tracedeck-metrics`,
`tracedeck-traces` each exactly once).

## Med1 — mock silently masking outages

`bootstrap.ts`: the mock fallback (`startMockStream()`) now fires **only** when
`import.meta.env.VITE_USE_MOCK === "true"` is explicitly set. Default behavior (flag unset) on a
failed `/api/sessions` probe now calls `sessionListStore.getState().setConnectionStatus("error")`
instead of silently starting the fake stream. No new UI needed — `ConnectionBadge.tsx` already had
an `"error"` state wired up (red dot, label "disconnected"), it just was never reached from this
path before. Mock code (`mockFixtures.ts`/`mockStream.ts`) is untouched and still fully usable for
dev via `VITE_USE_MOCK=true`.

## Low2 — .gitignore

Added `.env.local` to `apps/tracedeck/.gitignore` (alongside the existing `.env`).

## Verification

- `pnpm run typecheck` (web): clean, exit 0 (`tsc -b --noEmit`).
- `pnpm run build` (web): clean, exit 0. Confirmed injected Grafana values present in
  `dist/assets/index-*.js` (see H1 above).
- Metrics pipeline: see M2 section — mechanism proven via synthetic real-schema delta push;
  live-session confirmation blocked on no session emitting telemetry during the verification
  window (environmental, documented above, recommended as a 1-query follow-up).
