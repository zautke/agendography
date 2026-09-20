# task-dag.md — TRC-003 (Deck Construction Unit) executable Phase-3 task DAG

Author: TRC-002 Lead Architect. Date 2026-07-07. Status: FROZEN. Maps to the 6 build roles named in the plan's TRC-003 roster; Overseer/Context-Manager/Scribe run per the std template and are not repeated here.

## 1. Task graph

```mermaid
graph TB
    subgraph Lane_A0["A0 — tracecap Port Engineer (PRIMARY LANE, worktree-isolated)"]
        A0_1["Fix writer.py:14/54/63\nmsvcrt/fcntl branch\n(ADR-capture-port #1-3)"]
        A0_2["Guard chmod no-ops\nwriter.py:43, eventstream.py:65\n(ADR-capture-port #4-5)"]
        A0_3["Fix discover.py encode_cwd\n+ pinned test\n(ADR-capture-port #6)"]
        A0_3b["REQUIRED (Overseer-gate correction):\nstamp subagent lineage into tail envelope —\nagent_id from sidechain filename,\nspawn_depth/parent_tool_use_id from\nagent-<hex>.meta.json sidecar + pinned test\n(architecture.md §3 item 1)"]
        A0_4["Unit suite green on Windows\npython platform\\claude\\hooks\\tracecap\\tests\\test_tracecap.py\n(NOT pytest — architecture.md §3 item 7)"]
        A0_5["DUAL-RUN wiring: 10 trace_entry.py\nentries incl. SubagentStart superset\n(ADR-hook-migration §2/§4A)"]
        A0_6["PARITY: 3 real sessions,\nlegacy vs tracecap diff INCL.\nlineage-field parity (agent_id/spawn_depth/\nparent_tool_use_id) — cannot pass without A0_3b\n(capture-test-plan.md §2.2)"]
        A0_7["CUTOVER: remove 10 legacy entries,\ntimestamped backup = rollback\n(ADR-hook-migration §4C)"]
        A0_1 --> A0_2 --> A0_3 --> A0_3b --> A0_4 --> A0_5 --> A0_6 --> A0_7
    end

    subgraph Lane_S["S — Stream Server Engineer (worktree-isolated, parallel from day 1)"]
        S_1["server skeleton: Hono +\n@hono/node-server, TS strict"]
        S_2["tailer.ts: per-file byte-offset,\npartial-line buffer, rewrite detect"]
        S_3["adapter.ts: DashEvent mapping\n(both schemas, 3 binding constraints\narchitecture.md §3 items 1-3)\nvs test/fixtures (3 real legacy sessions)"]
        S_4["SSE endpoint + REST companions\n(sse-protocol.md, id: <sink>:<sessionId>:<seq>)"]
        S_5["Headless verify: curl -N shows\nlive events, zero UI running"]
        S_1 --> S_2 --> S_3 --> S_4 --> S_5
    end

    subgraph Lane_G["G — Grafana Stack Engineer (worktree-isolated, parallel from day 1)"]
        G_1["docker-compose.yml (otel-lgtm:0.28.0,\n127.0.0.1-bound ports, ADR-grafana Decision 2)"]
        G_2["provisioning/dashboards/ (provider.yaml\n+ 2 committed JSON, fixed UIDs)"]
        G_3["Apply OTel env block to SSoT settings.json\n(DECOUPLED from A0 cutover —\narchitecture.md §4 adjudicated ruling)"]
        G_4["Verify PromQL panel names via Grafana\nExplore metric browser — ONLY 2 of 8\nprimary-confirmed (cost usage, token usage);\n6 pattern-derived, must verify live"]
        G_5["Run real session w/ telemetry ->\nTraceQL {name=\"claude_code.interaction\"}\nreturns spans; screenshot evidence"]
        G_1 --> G_2 --> G_3 --> G_4 --> G_5
    end

    subgraph Lane_F["F — Dashboard Frontend Engineer (starts once SSE contract frozen — already frozen, Phase 2)"]
        F_1["Vite+React+Tailwind scaffold,\ndesign-tokens.md applied"]
        F_2["SessionList, EventLane, AgentLanes,\nInspector, MarkerTimeline, Waterfall\n(ux-plan.md component inventory)"]
        F_3["Build against S's fixture-driven\nmock SSE stream (not blocked on\nlive tracecap capture)"]
        F_1 --> F_2 --> F_3
    end

    S_3 -.fixtures shared.-> F_3

    subgraph Lane_I["I — Integration Engineer (converges the other lanes)"]
        I_1["pnpm workspace (apps/tracedeck/ only,\nroot .agents stays package.json-free\n— confirmed, architecture.md §2)"]
        I_2[".env + .env.example\n(9 keys, env-ssot.md)"]
        I_3["Dev fixtures pack: 3 real legacy\nsessions incl. 1 with subagents"]
        I_4["Root scripts: pnpm dev / check /\ngrafana:up:down"]
        I_5["runbook-draft.md: start/stop/verify"]
        I_1 --> I_2 --> I_3 --> I_4 --> I_5
    end

    S_5 --> I_1
    F_3 --> I_1
    G_2 --> I_1

    subgraph Lane_Sentinel["Live-Capture Sentinel (continuous, read-only, haiku)"]
        SENT["After every A0/hook merge:\nverify live capture unbroken —\nnew envelopes appear, no hook stderr,\nsettings.json valid JSON.\nRED flag + blocks merges on regression."]
    end
    A0_5 -.triggers checks.-> SENT
    A0_6 -.triggers checks.-> SENT
    A0_7 -.triggers checks.-> SENT

    HookGate{"HOOK CUTOVER GATE\nonly after A0_6 = 3/3 parity PASS\n+ capture-test-plan §2.3 concurrency clean"}
    A0_6 --> HookGate --> A0_7

    I_5 --> E2E["Live E2E smoke: real session\nvisible in dashboard <2s (measured)"]
    A0_7 --> E2E
    G_5 --> E2E

    E2E --> GATE7["7 hard-gate items — see §3"]
```

## 2. What starts in parallel, what's blocked, worktree isolation

- **Day 1, fully parallel, each in its own git worktree:** A0 (tracecap Port Engineer), S (Stream Server Engineer), G (Grafana Stack Engineer). None of the three blocks on either of the other two starting — S builds against the 24 existing real legacy sessions (tracecap sink is empty until A0 lands, but the legacy sink already has live data today), G's compose/dashboards need no tracecap input at all.
- **`A0_3b` is a required addition, not original scope.** The Phase-2 Overseer gate found the original contract's subagent-lineage mechanism (a join from `manifest.json.sources[tail_source]`) referenced a key that does not exist in tracecap's manifest — verified directly against `poacher.py`'s `sweep()` source. `A0_3b` is the corrected, verified fix (stamp `agent_id`/`spawn_depth`/`parent_tool_use_id` into the tail envelope from the sidechain filename + its real, on-disk `.meta.json` sidecar) and is placed before `A0_4` (unit suite green) so its pinned test is part of the same green baseline, and necessarily before `A0_6` (parity), since the parity diff compares exactly these fields between sinks.
- **F (Dashboard Frontend Engineer) starts once the SSE contract is frozen** — it already is, as of this document (`sse-protocol.md` + `adapter-schema.md`, both Phase 2 outputs). F builds against S's fixture-driven mock SSE stream, not against a live server — F and S can run concurrently, F is not gated on S's completion, only on the contract (frozen) and on S publishing its fixtures directory early (a thin, near-immediate dependency, not a phase-end one).
- **Blocked on the tracecap port specifically:** nothing in S, G, or F is blocked on A0. Only the **hook cutover** (removing the 10 legacy hook entries) is blocked on A0, and specifically on A0's own internal gate (§HookGate below) — no other lane touches `settings.json`'s `hooks` block.
- **Blocked on the SSE/adapter contract freeze:** F only (already satisfied — contract is frozen as of this Phase 2 deliverable; F may start immediately, not after S completes).
- **The hook cutover gate:** `A0_6` (3/3 parity) must PASS, and `capture-test-plan.md` §2.3's two concurrency checks (the existing `test_concurrency` re-pass, plus the new live-session interleave check) must be clean, before `A0_7` (CUTOVER: remove legacy entries, take timestamped backup) is permitted. This gate is entirely internal to Lane A0 — it does not block S/G/F, which never touch the `hooks` block.
- **Live-Capture Sentinel runs continuously**, starting the moment A0 makes its first hook-wiring change (`A0_5`, DUAL-RUN) and continuing through `A0_7` (CUTOVER) and beyond — it is the only lane with no defined end-of-Phase-3 stop point (plan: "continuous lane").
- **Convergence (Integration Engineer):** `I_1` (workspace + `.env`) needs *some* output from S (server skeleton exists), G (compose/dashboards exist), and F (build exists) to wire the root scripts and runbook meaningfully — this is a "each lane has produced its skeleton" convergence, not "each lane is fully done." `E2E` (final smoke) needs `I_5` (runbook), `A0_7` (cutover complete, tracecap is now the sole hook path being measured), and `G_5` (TraceQL proof) — this is the one true full-convergence point in the graph.

## 3. The 7 hard-gate verification items (plan baseline, corrected)

1. **tracecap test suite green on Windows.** Corrected invocation (capture-test-plan.md §1, architecture.md §3 item 7): `python C:\Users\me\.agents\platform\claude\hooks\tracecap\tests\test_tracecap.py` — exit code 0. **Not** `python -m pytest ...` (would error on collection for every test — no fixture named `tmp`). Must run *after* the A0_1-A0_3 fixes land; a pre-port run failing is expected and not itself evidence of a broken gate.
2. **tracecap wired + capturing THIS machine's real sessions to its own sink, parity-checked vs legacy.** Baseline gate minimum: ≥1 session with a clean parity diff (capture-test-plan.md §2.2 procedure). Note the stricter bar: **CUTOVER itself (`A0_7`) requires 3/3**, per ADR-hook-migration §4B — do not conflate the Phase-3 sign-off minimum (1) with the cutover precondition (3); both are real requirements, at different points in the DAG.
3. **`pnpm build` + typecheck + lint clean, TS strict.** One command (Integration Engineer's `pnpm check`), zero disabled lints/tests as workaround (CLAUDE.md binding).
4. **Live E2E smoke: real Claude Code session event visible in dashboard <2s (measured).** Timestamp delta from hook fire to browser paint, not estimated — `E2E` node in §1.
5. **OTel spans queryable in Tempo via TraceQL + metrics dashboard populated.** TraceQL: `{ name = "claude_code.interaction" }` returns the session's trace (only for interactive/`-p`-invoked sessions — Agent-SDK/stream-json sessions structurally lack this span per #53954, expected not a defect). Metrics: **only 2 of 8 dashboard panels have primary-source-confirmed PromQL metric names** (`claude_code_cost_usage_USD_total`, `claude_code_token_usage_tokens_total` — reused across panels #2/#3 sliced by different labels); the remaining 6 (`claude_code_session_count_total`, `claude_code_active_time_total_seconds_total`, `claude_code_lines_of_code_count_total`, PR/commit counts, code-edit-tool-decision) are pattern-derived from the OTel Collector's naming convention and **must be verified against Grafana's Explore metric browser** (`G_4` in §1) before this gate item can be marked evidence-backed — a pattern-derived name that turns out wrong is a finding, not a gate pass.
6. **iframe route renders.** `/grafana` route loads `/d/tracedeck-metrics` and `/d/tracedeck-traces` via `?kiosk`, anonymous Viewer, no login prompt (ADR-grafana Decision 2, grafana-dashboards-plan.md).
7. **No placeholder claims — every feature demoed w/ artifact.** Applies across all 6 lanes; Overseer (TRC-003) re-runs the <2s measurement personally per the plan and attempts refutation before signing.

## 4. Cross-reference for TRC-003 sign-off evidence package

- Parity evidence: `phase-3/capture-notes.md` (A0 lane output, per plan roster).
- Server headless proof: `curl -N` transcript in `phase-3/` (S lane).
- Grafana screenshot evidence + PromQL verification log: `phase-3/` (G lane) — must explicitly record which of the 8 panel names were confirmed live vs. which needed correction from the pattern-derived guess.
- Runbook: `phase-3/runbook-draft.md` (I lane) — must document both the DUAL-RUN state and the post-CUTOVER state, since Phase 3 execution passes through both.
- Sentinel log: `phase-3/capture-sentinel-log.md` — continuous timestamped checks, zero gaps expected from `A0_5` onward.
