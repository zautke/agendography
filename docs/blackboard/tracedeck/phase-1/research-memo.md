# TRC-001 Research Memo — Consolidated Stack Recommendation (tracedeck V1)

Synthesis of three raw fieldwork memos (raw-memo-otel.md, raw-memo-grafana.md, raw-memo-frontend.md) plus delta re-verification, both dated 2026-07-06. Program objective: tracecap fully functional on Windows, reporting to a Grafana-backed dashboard (tracedeck).

## 1. Capture-plane inventory — tracecap Plane 1/2/3

This is a synthesis, not a re-read of tracecap's own source (out of scope for this team — do not touch tracecap/trace-capture source or settings.json). It reconciles what Claude Code's own OTel surface emits (raw-memo-otel.md) against tracecap's role as **primary sink target**. Confirm against the actual tracecap implementation in Phase 2 (TRC-002).

**Plane numbering corrected 2026-07-07 per Overseer review against the authoritative KB `tracecap/tracecap-architecture`** — Plane 1 = hook-envelope/transcript capture (system of record); Plane 2 = `eventstream.py` SSE subscriber → `eventstream.jsonl`; Plane 3 = OTel push toggle → external OTLP collector (the Grafana lane). Plane 2 was not independently characterized by this team's fieldwork (raw-memo-otel/grafana/frontend.md do not cover it) — flagged as a gap in unknowns.md #5, not fabricated here.

| Plane | Mechanism | What it emits | What ONLY it emits | Gating / caveats |
|---|---|---|---|---|
| **Plane 1 — hook-envelope / transcript JSONL (tracecap itself, system of record)** | Filesystem hook capture (`trace_entry.py` envelopes) + transcript/subagent-sidechain tail, tailed directly (chokidar, byte-offset) → `events.jsonl` | Full raw hook payloads / transcript content, including verbatim thinking + subagent deliberation | The only plane with **100% content fidelity** (no 60KB truncation, no beta gate, no sampling) and the only plane that works identically regardless of how the observed Claude Code session was invoked (`-p`, interactive, or Agent-SDK stream-json) | Not an OTel signal at all — this is tracecap's own capture path. Per raw-memo-frontend.md §4, **no existing OSS project renders this hook-envelope sink** (closest precedents target `~/.claude/projects` transcripts or API-proxy logs instead) — tracedeck is a novel surface here. |
| **Plane 2 — `eventstream.py` SSE subscriber → `eventstream.jsonl`** | Not covered by this team's Phase 1 fieldwork | Per the tracecap architecture KB (not independently re-verified here) | Unknown — this pass has no primary-source basis for this row's content | **Unverified.** Carried to unknowns.md #5 for Phase 2 (TRC-002) confirmation against tracecap's actual source. |
| **Plane 3 — OTel push toggle → external OTLP collector (Grafana lane)** | `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1` + `OTEL_TRACES_EXPORTER`/`OTEL_METRICS_EXPORTER`/`OTEL_LOGS_EXPORTER=otlp` → OTLP → `grafana/otel-lgtm` | **Trace signal:** span tree `claude_code.interaction` → `claude_code.llm_request` + `claude_code.tool` → `.tool.blocked_on_user`/`.tool.execution`. **Metrics/logs signal:** 8 metrics (token/cost usage, LOC, PR/commit counts, active time, code-edit decisions) + ~20 event types (`user_prompt`, `assistant_response`, `tool_result`, `tool_decision`, `permission_mode_changed`, `hook_execution_*`, `compaction`, etc.) with attribution attrs (`query_source`, `skill.name`, `mcp_tool.name`) | The only plane with a **causal span tree** (trace/span IDs, parent-child nesting, cross-process TRACEPARENT propagation into subagents/Bash/PowerShell) — needed for a waterfall view — and the only plane with **pre-aggregated Prometheus-ready counters** + session/org/account correlation | Beta, gated behind two env vars for the trace signal. **Trace signal broken on Agent-SDK/`stream-json` input path**: only `claude_code.llm_request` emitted, `interaction`/`tool` spans missing — confirmed still true, won't-fix (see §3, issue #53954). The metrics/logs signal is an independent exporter pipeline within this same plane, unaffected by that gap, and can be enabled without the beta trace flag. Content gates (`OTEL_LOG_TOOL_CONTENT`, etc.) default OFF and truncate at 60KB when on. Direct `-p`/interactive CLI path is unaffected for either signal. |

**Implication for architecture:** because Plane 3's trace signal is confirmed broken (won't-fix) under Agent-SDK/stream-json invocation, tracecap (Plane 1) is the only reliable path to full-fidelity, invocation-mode-independent capture, and Plane 3 (OTel/Grafana) should be treated as a *supplementary* correlation/metrics layer feeding Grafana, not the mechanism tracedeck depends on for its own live-tail UI. This makes tracecap's role as "primary sink target" a hard requirement, not a design preference.

## 2. OTel env matrix (Claude Code)

Full matrix in raw-memo-otel.md §"Env vars" — unchanged by delta check. Load-bearing subset for V1:
- `CLAUDE_CODE_ENABLE_TELEMETRY=1` + `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1` → required for any trace/span data.
- `OTEL_TRACES_EXPORTER=otlp`, `OTEL_EXPORTER_OTLP_PROTOCOL=grpc`, `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:<otel-lgtm-grpc-port>` (grpc :4317 for otel-lgtm).
- Do not rely on `OTEL_LOG_TOOL_CONTENT` for full content (60KB truncation) — that's what Plane 1 (tracecap's own hook-envelope capture) is for.

## 3. DELTA TABLE — re-verification of load-bearing pins (checked 2026-07-06)

| Claim (from raw memos) | Still true? | Source + date checked |
|---|---|---|
| Claude Code CLI latest = **2.1.202** | ✅ Confirmed, unchanged | `registry.npmjs.org/@anthropic-ai/claude-code/latest` direct query, 2026-07-06 |
| `grafana/otel-lgtm` latest image tag = **v0.28.0** | ✅ Confirmed latest (no newer release since) | GitHub API `repos/grafana/docker-otel-lgtm/releases/latest`, 2026-07-06 — published 2026-05-15T09:57:13Z; next-newest is v0.27.1 (2026-05-08) |
| Grafana OSS latest = **13.1.0** | ✅ Confirmed | github.com/grafana/grafana/releases, 2026-07-06 — released 2026-07-01 15:18 UTC (patch trains 13.0.3/12.4.5/12.3.8/11.6.16 released 2026-06-23, as the memo distinguished) |
| Hono pin = **4.12.x** (exact: 4.12.28) | ✅ Confirmed exact patch | `registry.npmjs.org/hono/latest`, 2026-07-06 |
| Vite pin = **8.1.x** (exact: 8.1.3) | ✅ Confirmed exact patch | `registry.npmjs.org/vite/latest`, 2026-07-06 |
| chokidar pin = **5.0.0** | ✅ Confirmed exact | `registry.npmjs.org/chokidar/latest`, 2026-07-06 |
| `@tanstack/react-virtual` pin = **3.14.x** (exact: 3.14.5) | ✅ Confirmed exact patch | `registry.npmjs.org/@tanstack/react-virtual/latest`, 2026-07-06 |
| zustand pin = **5.0.x** (exact: 5.0.14) | ✅ Confirmed exact patch | `registry.npmjs.org/zustand/latest`, 2026-07-06 |
| Tempo bundled in otel-lgtm = **2.10.5** | ✅ Confirmed unchanged (also confirms bundled Grafana v13.0.1, Prometheus v3.11.3, Loki v3.7.1, OTel Collector v0.151.0 for v0.28.0) | Web search citing v0.28.0 release notes/Dockerfile, 2026-07-06 — resolves part of the "otel-lgtm bundled versions" unknown, see unknowns.md |
| Issue **#53954** (stream-json/SDK-mode span gap) — open risk, "re-verify on 2.1.202" | ⚠️ **CHANGED — elevated risk, not resolved.** Confirmed **CLOSED as `not_planned`** (won't-fix), not fixed. | `gh api repos/anthropics/claude-code/issues/53954`, 2026-07-06: `state=closed`, `state_reason=not_planned`, `created_at=2026-04-27T15:42:43Z`, `closed_at=2026-05-29T22:41:03Z` |

**Net effect of delta pass:** every version pin holds exactly as researched — zero pin churn. The one behavioral risk item moved from "open bug, might get fixed" to "confirmed permanent limitation, Anthropic will not fix" — this is a harder constraint on the architecture (see §1 implication) than the original memo assumed, not a softer one.

## 4. Grafana topology (otel-lgtm)

`grafana/otel-lgtm:v0.28.0` — single container, ports 4317 (OTLP gRPC), 4318 (OTLP HTTP), 3000 (Grafana UI), 9090 (Prometheus), 3200 (Tempo), 4040 (Pyroscope). Bundles OTel Collector v0.151.0 + Prometheus v3.11.3 (not Mimir) + Tempo v2.10.5 + Loki v3.7.1 + Pyroscope + Grafana v13.0.1, datasources pre-provisioned. Explicitly scoped by upstream as "development, demo, testing" only — acceptable for V1 (local single-node), reassess for any hosted/multi-tenant post-V1 scope.

Dashboards: classic file provisioning (`provisioning/dashboards/*.yaml`, `type: file`) is SOTA for local compose — deterministic, zero external deps. Import community dashboard 25255 (Prometheus, Claude Code metrics) for Plane 3's metrics signal; hand-build a Tempo TraceQL waterfall board for Plane 3's trace signal (no community dashboard exists keyed to raw `gen_ai.*` semconv or Claude Code traces — confirmed gap). Embed via iframe only (`allow_embedding=true` + anonymous Viewer role) — the only supported external-embed path; `/d-solo/<uid>/<slug>` per panel. All Prom/Loki/Tempo panels poll (5s floor); no live push except Grafana Live (not needed for V1 — SSE from tracecap's own server covers live tail, see §5).

## 5. React realtime stack

Server: **Hono 4.12.28** + `@hono/node-server` single multiplexed SSE endpoint (`streamSSE` helper) — SSE over WebSocket for this one-way fan-out (2026 consensus). **chokidar 5.0.0** for file-tail (ESM-only, Node ≥20.19), byte-offset reads, `awaitWriteFinish` + polling fallback. Windows 11 tailing of actively-written JSONL is safe (libuv opens with `FILE_SHARE_READ|WRITE|DELETE`) — verified against libuv source, not just docs.

Client: **Vite 8.1.3** + **React 19.2.7** + **zustand 5.0.14** (vanilla store per session, rAF-batched commits, ≤60 rerenders/s regardless of event rate) + **@tanstack/react-virtual 3.14.5** (`anchorTo:'end'`, `followOnAppend` for chat/log auto-scroll) + **uPlot 1.6.32** for streaming charts (canvas; 10% CPU/12MB vs ECharts' 70%/85MB at 3600pts/60fps — Recharts ruled out, SVG DOM thrashes past 5K points) + **react-json-view-lite 2.5.0** for JSON trees + **shiki 4.3.1** (lazy) for code/diff + **Tailwind 4.3.2** (CSS-first, `@tailwindcss/vite`).

## 6. Waterfall-hand-roll decision

No maintained drop-in React span-waterfall component exists (Jaeger UI is a full app not a library; several candidates are stale, Svelte, or Vue). **Decision: hand-roll (~150 LOC)** — rows via TanStack Virtual, bars as positioned/scaled divs, borrowing layout ideas from `mesaglio/otel-front` (React+Vite, not a dependency). This is a build-not-buy call driven by absence of alternatives, not preference.

## 7. Precedent gap

Five adjacent OSS projects were surveyed (delexw/claude-code-trace, d-kimuson/claude-code-viewer, jhlee0409/claude-code-history-viewer, badlogic/lemmy claude-trace, winfunc/opcode). **None render tracecap's hook-envelope sink** — all target `~/.claude/projects` transcripts or API-proxy logs. tracedeck is confirmed a novel surface with no direct precedent to copy; the closest analog (delexw/claude-code-trace) is architecturally different (Tauri2 desktop app, not a web dashboard).

## 8. V1 / post-V1 boundary

**In V1:**
- tracecap (Plane 1) as primary capture + sink, Windows-native, chokidar-based tail.
- Hono SSE server, single multiplexed endpoint, one vanilla zustand store per session.
- React dashboard: virtualized log/chat view, hand-rolled waterfall, uPlot streaming metrics, JSON tree viewer.
- `grafana/otel-lgtm:v0.28.0` single container for Plane 3 OTel ingestion (traces best-effort via direct `-p`/interactive invocation only, given #53954; metrics/logs via standard exporters).
- Classic file-provisioned Grafana dashboards, iframe-embedded (`allow_embedding` + anon Viewer).

**Post-V1 (explicitly deferred):**
- Any fix/workaround for Agent-SDK stream-json span gaps (Anthropic has closed this as won't-fix; a workaround would mean tracedeck synthesizing its own interaction/tool span boundaries from Plane 1 data, which is a real feature, not a bug-wait).
- Grafana Git Sync, Foundation SDK typed codegen, @grafana/scenes — all overkill or inapplicable for a single local instance.
- Multi-tenant/hosted Grafana (otel-lgtm is dev/demo/test scoped only).
- Tempo 3.0 single-binary migration (otel-lgtm bundles 2.10.5; no forcing function to move off it for V1).

## 9. Tradeoff / decision table

| Decision | Chosen | Rejected alternatives | Why |
|---|---|---|---|
| Trace ingestion backend | `grafana/otel-lgtm:v0.28.0` (Tempo 2.10.5 bundled) | Standalone Tempo 3.0 single-binary | One container, pre-provisioned datasources, zero extra compose complexity for local V1; 3.0's Kafka-mode features are irrelevant locally |
| Push mechanism (tracecap → browser) | SSE (Hono `streamSSE`) | WebSocket | One-way stream only; SSE gets auto-reconnect + Last-Event-ID for free, avoids HTTP/1.1 6-conn cap via single multiplexed endpoint |
| File tail | chokidar 5.0.0 + byte-offset read | `fs.watch` native, polling-only | chokidar's `awaitWriteFinish`/polling fallback plus confirmed-safe Windows semantics via libuv |
| Chart rendering | uPlot | Recharts, ECharts | Recharts SVG thrashes past ~5K points; uPlot is 7x lighter on CPU/memory at streaming volumes |
| Span waterfall | Hand-rolled (~150 LOC) | Any existing library | None maintained/React/library-shaped; confirmed via survey, not assumption |
| Grafana embedding | iframe (`d-solo`) + anon Viewer | @grafana/scenes, Public/Shared dashboards | Only supported external-embed path for OSS; scenes is in-plugin only |
| Dashboard definition | Classic file provisioning | Foundation SDK, Git Sync | Deterministic, no external Git dependency, current and fully supported |

## 10. Program-critical risk

The #53954 closure (won't-fix) means **tracedeck must not depend on Claude Code's Agent-SDK/stream-json OTel span emission for its core waterfall view**. tracecap is a passive hook-based observer — it never invokes Claude Code itself, so it has no "invocation mode" of its own. The open question is instead: **what invokes the Claude Code sessions tracecap is observing** — interactive CLI / `-p` versus Agent-SDK/stream-json/headless — since that determines whether the OTel span tree those sessions emit is complete. If the observed sessions run under Agent SDK (stream-json), their Plane 3 OTel traces will structurally lack interaction/tool spans (llm_request-only, per #53954) — Plane 1 (tracecap's own hook-envelope file capture) is the reliable substitute regardless of the observed session's mode, reinforcing the primary-sink-target requirement from the program's stated objective. This should be a named ADR question for TRC-002 (Phase 2): identify what invokes the Claude Code sessions under observation on Windows before assuming the Grafana OTel lane's trace-plane data is complete.
