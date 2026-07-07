# OTel env matrix — where it lives, and why (tracedeck V1)

**Owner:** Grafana/OTel Architect (TRC-002) · **Date:** 2026-07-06

## Decision: SSoT `settings/global/claude-settings.json` `env` block, synced to live `~/.claude/settings.json` at hook-cutover time

**Chosen over:** OS/user-level environment variables (PowerShell `$PROFILE`, Windows System Environment Variables, or a `.env` sourced by a shell wrapper).

### Verification this session

Fetched `code.claude.com/docs/en/monitoring-usage` directly (2026-07-06) to confirm the mechanism exists and its precedence, rather than assuming from training data:
- Claude Code's `settings.json` supports a top-level `"env"` object; the documented managed-settings example sets exactly this class of variable (`CLAUDE_CODE_ENABLE_TELEMETRY`, `OTEL_METRICS_EXPORTER`, `OTEL_LOGS_EXPORTER`, `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`).
- Documented precedence: **env vars defined in the managed settings file have high precedence and are not overridden by user-level or OS env vars.** This is the opposite of shell-profile env vars, which are trivially overridden per-terminal, per-shell, or by any tool that spawns Claude Code without inheriting that particular profile (e.g. VS Code's integrated terminal on a fresh window, a scheduled task, a different shell entirely).

Checked live: both `C:\Users\me\.agents\settings\global\claude-settings.json` and `C:\Users\me\.claude\settings.json` currently have **no top-level `env` block at all** — this is new surface, not an edit to existing config, and both files already carry the 10 trace-capture hook entries, so the OTel `env` block joins config that is already global-scope-by-construction (the hooks already fire on every session, everywhere, always — this decision doesn't introduce a new global-scope pattern to the file, it uses the one already in place).

### Justification against the "every session" cost

The task brief names the cost directly: *"hooks/telemetry observe EVERY session including the multi-agent build sessions."* This is evaluated, not waved away:

1. **It is the intended behavior, not a side effect.** The plan's PRD (line 11) states the dashboard must live-feed "**all** Claude Code OTel traces" — not traces scoped to tracedeck development sessions specifically. A user-level or per-project env approach would under-deliver the PRD by only instrumenting sessions launched under that specific shell/profile/project, missing exactly the multi-agent program-build sessions (TRC-001..006) that are themselves the richest trace data tracedeck will have to show off in Phase 6's UAT ("watch your own exercise appear live").
2. **Reliability beats scope-narrowing here.** Because the settings.json `env` block is read by the Claude Code binary directly (not injected by a shell), it applies identically whether a session is launched from PowerShell, an IDE terminal, a scheduled task, or a subagent spawn — which matters because this program spawns dozens of subagents across six phases, each a fresh process that would need to separately inherit a shell-level env var. One settings.json edit instruments all of them; N shell profiles would not.
3. **Consistent with the Config SSoT rule already in force for this file.** The 10 existing hook entries are the precedent: global behavior lives in `settings/global/claude-settings.json`, synced to the live `~/.claude/settings.json` copy, exactly as ADR-hook-migration (Capture Architect) already plans to do for the `trace_entry.py` dual-run cutover. Putting OTel env in a *second*, differently-scoped mechanism (user env vars) would violate CLAUDE.md's Config SSoT principle by splitting "how Claude Code sessions on this machine behave" across two unrelated config surfaces.
4. **Residual risk, named and owned:** this does mean every session on this host — including ones with no relation to tracedeck at all — will emit metrics/logs/traces to `localhost:14317` once this ships. That is bounded risk, not unbounded: the endpoint is `127.0.0.1`-bound (ADR-grafana Decision 2), so nothing leaves the machine; content gates (below) default OFF, so span/metric *shape* is exported but prompt/response/tool *content* is not, by default. The Security & Privacy Reviewer (TRC-004) owns the final call on whether this posture is acceptable to ship; this ADR documents the tradeoff, it does not overrule that gate.

### Where exactly — sync mechanics

Written once to `C:\Users\me\.agents\settings\global\claude-settings.json` (the SSoT). Propagated to the live `C:\Users\me\.claude\settings.json` by the **same sync step** ADR-hook-migration (Capture Architect) already performs for the `trace_entry.py` hook cutover — not a second, separate sync procedure. Sequencing: land in SSoT first, timestamped-backup the live file, then apply both the hook-migration edit and this `env` block in one sync pass, so there is exactly one live-settings edit event to roll back if either change needs reverting.

## Full env block (final, for TRC-003 to write verbatim)

```json
{
  "env": {
    "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
    "CLAUDE_CODE_ENHANCED_TELEMETRY_BETA": "1",
    "OTEL_METRICS_EXPORTER": "otlp",
    "OTEL_LOGS_EXPORTER": "otlp",
    "OTEL_TRACES_EXPORTER": "otlp",
    "OTEL_EXPORTER_OTLP_PROTOCOL": "grpc",
    "OTEL_EXPORTER_OTLP_ENDPOINT": "http://localhost:14317"
  }
}
```

`OTEL_EXPORTER_OTLP_ENDPOINT` points at `OTLP_GRPC_PORT` (14317, ADR-grafana port table) — the host-published gRPC port of the otel-lgtm container, not the container-internal 4317. This is a literal value here (settings.json has no `.env` interpolation), so TRC-003's Integration Engineer must keep this string in sync with `.env`'s `OTLP_GRPC_PORT` by construction (both derive from the same ADR-grafana table) — flag any future port renumbering as a two-file edit, not one.

## Content gates — default posture

| Var | Default | V1 posture | Why |
|---|---|---|---|
| `OTEL_LOG_USER_PROMPTS` | off | **stay off** | Prompts are the most sensitive content class; Plane 3 (tracecap) already captures this with full fidelity and no 60KB truncation — Grafana lane doesn't need to duplicate it. |
| `OTEL_LOG_ASSISTANT_RESPONSES` | off | **stay off** | Same reasoning — Plane 3 is the fidelity-complete path (`research-memo.md` §1). |
| `OTEL_LOG_TOOL_DETAILS` | off | **stay off** | Tool arguments can contain file paths, command strings, secrets-in-output. |
| `OTEL_LOG_TOOL_CONTENT` | off | **stay off** | Truncates at 60KB even when on (`research-memo.md` §2) — degraded fidelity for a sensitivity cost; no reason to pay it. |
| `OTEL_LOG_RAW_API_BODIES` | off | **stay off** | Widest-surface content gate; no V1 feature consumes raw API bodies. |

**Recommended default: all five content gates OFF for V1.** This gives Grafana the *shape* of every session (span names, durations, token/cost counts, tool names, event types) with zero prompt/response/tool-argument content leaving the process boundary into the OTLP pipeline — the metrics dashboard and the traces dashboard (see `grafana-dashboards-plan.md`) are both built entirely from shape-only data; neither needs a content gate on. This is a recommendation, not a unilateral close: the Security & Privacy Reviewer (TRC-004, per the plan's roster) is named as owning the final call, and should re-examine this table against the running system, not just this document, before Phase 4 signs off.

## Export intervals (near-real-time honesty)

- `OTEL_TRACES_EXPORT_INTERVAL` — default **5000ms**, unset (keep default). Matches the Grafana panel refresh floor (`min_refresh_interval = 5s`, `raw-memo-grafana.md` §2) — no benefit to exporting traces faster than the dashboard can poll them.
- `OTEL_METRIC_EXPORT_INTERVAL` — default **60000ms**. **Leave at default for V1** — lowering this increases OTLP traffic and Prometheus scrape cardinality for a dashboard that already polls at a 5s floor on the Grafana side; the metrics dashboard's "near-real-time" label should read as 60s-ish freshness for cost/token counters, not 5s, and `grafana-dashboards-plan.md` states this explicitly so nobody overclaims latency in Phase 6 UAT.
- Do not set `OTEL_LOGS_EXPORT_INTERVAL` below its 5000ms default for the same reason.

## Cross-check against `.env` SSoT (this document owns no ports, references ADR-grafana's)

| `.env` key | Used by this matrix as |
|---|---|
| `OTLP_GRPC_PORT=14317` | Literal host/port in `OTEL_EXPORTER_OTLP_ENDPOINT` above |

No other `.env` keys are consumed by the OTel env block — everything else in the table above is a Claude Code behavior toggle, not a tracedeck-owned config value, so it lives in `settings.json`, not `.env` (SSoT scope is "config tracedeck/tracecap own," not "every env var anywhere" — Claude Code's own telemetry toggles are upstream-owned surface).
