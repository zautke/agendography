# architecture.md — tracedeck V1 integrated design of record

Author: TRC-002 Lead Architect. Date 2026-07-07. Status: FROZEN — Phase 3 (TRC-003) implements, does not deviate without a new ADR.

Inputs integrated (all read read-only, this session): `adr/ADR-capture-port.md`, `adr/ADR-hook-migration.md`, `adr/capture-test-plan.md` (Capture Architect); `contracts/adapter-schema.md`, `contracts/sse-protocol.md` (Stream Contract Architect); `ux-plan.md`, `design-tokens.md` (UX Architect); `adr/ADR-grafana.md`, `otel-env-matrix.md`, `grafana-dashboards-plan.md` (Grafana/OTel Architect); `phase-1/research-memo.md`, `phase-1/unknowns.md`, `phase-1/overseer-verdict.md`; plan baseline `use-kb-prime-use-superpowers-tender-twilight.md` §"Technical Architecture". This document supersedes the plan baseline's Technical Architecture section wherever the two disagree — the baseline was written before source was read; every ruling below is grounded in a specialist's direct read of the actual tracecap/legacy source or a live host check.

Two facts verified directly by the Lead Architect this session, not present in any specialist doc, that refine the record below:
- `C:\Users\me\.claude\settings.json` is a **symlink** to `C:\Users\me\.agents\settings\global\claude-settings.json` (confirmed via `ls -la`), not a copied file. There is no "sync step" — editing the SSoT file *is* editing the live file, atomically, for both the hook migration and the OTel env block. This simplifies (not contradicts) ADR-hook-migration §4 and otel-env-matrix.md's "sync mechanics" section: take one timestamped backup of the single real file before any edit; there is no second file to keep in lockstep.
- The `.agents` repo is already on branch `feat/tracedeck` with `settings/global/claude-settings.json` locally modified and `docs/blackboard/` untracked (`git status`, this session). Root `.agents/package.json` does not exist (confirmed via `ls`) and `apps/` does not yet exist. Both are residual risks, listed in §7.

---

## 1. Component / data-flow diagrams (Mermaid only)

### 1.1 CAPTURE flow (Plane 1 + Plane 2, file-lane — the primary objective)

```mermaid
flowchart TD
    subgraph ClaudeCode["Claude Code session (parent + subagents)"]
        HookFire["Hook event fires\n(10 events: SessionStart, UserPromptSubmit,\nPreToolUse, PostToolUse, SubagentStart,\nSubagentStop, Notification, Stop, PreCompact, SessionEnd)"]
    end

    HookFire -->|DUAL-RUN, Phase 3 A: both wired| Legacy["trace-hook.py\n(legacy, trace-capture/lib/*)"]
    HookFire -->|DUAL-RUN, Phase 3 A: both wired| TraceEntry["trace_entry.py\n(tracecap package)"]

    TraceEntry --> Lock["writer.Sink.lock()\nported msvcrt/fcntl branch\n(ADR-capture-port #1-3)"]
    Lock --> Tailer["tailer.py: byte-offset tail of\n~/.claude/projects/**/*.jsonl\n(main + subagent sidechains)"]
    Lock --> Poacher["poacher.py: SessionEnd sweep\n+ spill-merge + manifest write"]
    Tailer --> SinkFiles["TRACE_DIR/<session_id>/\nevents.jsonl + .offsets.json (tracecap-owned)"]
    Poacher --> Manifest["manifest.json\nsources{} map: {agent_id, spawn_depth,\nparent_tool_use_id} per subagent"]
    Legacy --> LegacyFiles["TRACE_ROOT/<session_id>/\nevents.jsonl + control.jsonl\n(ONE global seq counter across both files)"]

    subgraph Server["tracedeck server (Hono, single Node process)"]
        Watcher["chokidar: shallow watch on\nboth sink roots (TRACE_DIR, TRACE_ROOT)"]
        TailerSrv["per-file tailer\n(own read cursor, own memory —\nNEVER opens .offsets.json, NEVER writes\nto either sink file — read-only downstream)"]
        Adapter["adapter.ts\nlegacy: merge-sort events.jsonl + control.jsonl by seq;\nraw is string(line)/object(control) -> JSON.parse if string;\ntracecap: join agent lineage from manifest.json.sources[tail_source];\nboth: derive idx from raw.uuid/parentUuid/isSidechain"]
        SSE["SSE endpoint\nGET /api/stream?since=sessionId:seq,...\nid: <sink>:<sessionId>:<seq>"]
        REST["REST: /api/sessions,\n/api/sessions/:id/manifest,\n/api/sessions/:id/artifacts/*,\n/api/sessions/:id/raw?seq="]
    end

    SinkFiles --> Watcher
    Manifest --> Adapter
    LegacyFiles --> Watcher
    Watcher --> TailerSrv --> Adapter --> SSE
    Adapter --> REST

    subgraph Web["tracedeck web (React 19 + Vite)"]
        Store["zustand vanilla store\nper session, rAF-batched commit"]
        Lanes["EventLane (depth 0) + AgentLanes\n(slide-over per agent_id, Task-card driven)\n+ Inspector + MarkerTimeline + Waterfall"]
    end

    SSE -->|EventSource| Store --> Lanes
    REST --> Lanes
```

### 1.2 OTEL flow (Plane 3, Grafana lane — near-real-time supplement)

```mermaid
flowchart TD
    subgraph ClaudeCode2["Claude Code session (any invocation mode)"]
        OtelEnv["settings.json env block (SSoT, same file as hooks —\nsee symlink note above):\nCLAUDE_CODE_ENABLE_TELEMETRY=1,\nCLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1,\nOTEL_{TRACES,METRICS,LOGS}_EXPORTER=otlp,\nOTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:14317"]
        Spans["claude_code.interaction -> claude_code.llm_request\n+ claude_code.tool -> .tool.execution/.tool.blocked_on_user\n(full tree: interactive/-p only; llm_request-only\nfor Agent-SDK/stream-json, issue #53954 won't-fix)"]
        Metrics["8 metrics (token/cost usage, LOC,\nsession count, active time, PR/commit, code-edit decisions)\n+ ~20 event log records"]
    end

    OtelEnv --> Spans
    OtelEnv --> Metrics

    Spans -->|OTLP gRPC :14317| Collector["otel-lgtm container\n(grafana/otel-lgtm:0.28.0)\nOTel Collector v0.151.0"]
    Metrics -->|OTLP gRPC :14317 or HTTP :14318| Collector

    Collector --> Tempo["Tempo 2.10.5\n(bundled, TraceQL)"]
    Collector --> Prom["Prometheus 3.11.3\n(bundled)"]

    Tempo --> Grafana["Grafana v13.0.1 (bundled)\nGF_SECURITY_ALLOW_EMBEDDING=true\nGF_AUTH_ANONYMOUS_ENABLED=true (Viewer)\nprovisioning/dashboards/*.json (classic file provider)"]
    Prom --> Grafana

    Grafana -->|iframe: /d/tracedeck-traces\n/d/tracedeck-metrics ?kiosk| WebGrafanaRoute["tracedeck web: /grafana route\n(iframe only, no custom components,\nlabeled 'near-real-time', never 'live')"]
```

---

## 2. Monorepo and server-shape decisions

**Monorepo scope — pnpm workspace confined to `apps/tracedeck/`, confirmed against the actual repo root.** `ls C:\Users\me\.agents` shows no root `package.json` today; the plan baseline's claim that "root `.agents` stays package.json-free" is therefore not a future aspiration to protect, it is the current, verified state. Decision: `apps/tracedeck/pnpm-workspace.yaml` scopes exactly `server` and `web` as workspace packages; nothing Node-related is added at repo root. This is the minimum surface — no root tooling, no root lockfile, `.agents` remains a mixed-language monorepo where the Node island is fully contained under one directory.

**Server shape — single Hono process, confirmed over a split server.** One `@hono/node-server` process serves three concerns from one port (`TRACEDECK_SERVER_PORT`, 14550): the SSE endpoint, the REST companions, and (production only) the built `web/dist` static assets. In dev, Vite runs its own dev server on `TRACEDECK_WEB_PORT` (14551) for HMR, proxying `/api/*` to 14550 — this is a dev-ergonomics fork, not a second production topology. Rationale, Occam's Razor applied literally: a split server (API process + static-file process) would remove no present complexity — there is exactly one data source (the sink tailers) and no reason to scale the API and the static assets independently on a single local Windows dev host. `pnpm dev` boots both dev-mode processes concurrently; `pnpm build && pnpm start` boots the single production process. This also gives the plan's "decoupled by construction" requirement for free: `curl -N http://localhost:14550/api/stream` proves the server works with zero UI running, in both dev and prod topologies, because the API surface never depended on Vite to begin with.

**Grafana is a fourth, independent lifecycle** (`pnpm grafana:up`/`down`, its own docker-compose, ADR-grafana Decision 1-2) — not folded into the Hono process or the pnpm dev script, since it has its own container lifecycle and failure domain (Saboteur persona in TRC-006 explicitly tests killing it independently of the web/server processes).

---

## 3. Binding integration constraints (from specialist read-throughs — Phase 3 may not deviate without a new ADR)

1. **tracecap subagent lineage is a stamped passthrough, not a manifest join — corrected 2026-07-07, Phase-2 Overseer blocking finding.** The frozen contract originally claimed the adapter should join lineage from `manifest.json.sources[tail_source]`. That join target does not exist: direct read of `poacher.py`'s `sweep()` (the only writer of tracecap's `manifest.json`, lines 152-164) shows its keys are `v, session_id, claude_code_version, entrypoint, pid, captured_at, session_end_reason, cwd, counts, files, errors` — no `sources` map, no `seq`, anywhere. The `sources`-map/`seq` shape belongs to the **legacy** sink's manifest for the same session directory, not tracecap's (tracecap's own sink root, `TRACE_DIR`, was confirmed empty — there was no live tracecap manifest to have actually read when the original claim was written). Grepped the whole `tracecap` package for `agent_id`/`spawn_depth`/`parent_tool_use_id`/`agentId`: zero matches anywhere in current code.

   **The real, verified fix:** every `subagents/agent-<hex>.jsonl` sidechain file has a sibling `agent-<hex>.meta.json` written by Claude Code itself — confirmed on real, live sessions on this host (e.g. `agent-a025f92d748486a46.meta.json` = `{"agentType":"general-purpose","description":"...","toolUseId":"toolu_01HJofVHcpg55xuUnF7AVACG"}`; sampled across 15+ other real sessions, most additionally carry `"spawnDepth":1`). `poacher.py`'s sweep already copies these `.meta.json` files verbatim into `raw/subagents/` (its `_glob_files` globs `*`, not `*.jsonl`) — but nothing in tracecap today *parses* their content: `discover.py`'s `tail_sources()` returns only `.jsonl` paths, and neither `tailer.py` nor `schema.py` ever opens the sidecar.

   **Binding fix — new required A0 task, `task-dag.md` `A0_3b`, must land before the unit-suite-green gate (`A0_4`):** when the tailer pulls a `subagents/agent-<hex>.jsonl` source, it derives `agent_id` from the filename itself (`agent-<hex>` → `<hex>`, mirroring legacy's own `_agent_id_from`, `trace-capture/lib/watchset.py:63-66`), reads the sibling `<hex>.meta.json` once per source (cached in tailer `state`, not re-read per line), and stamps three new top-level envelope fields — `agent_id`, `spawn_depth` (from `spawnDepth`, default `1` when absent, matching legacy's own fallback exactly, `watchset.py:120`), `parent_tool_use_id` (from `toolUseId`) — onto every `build_tail_envelope` record for that source. This is additive to `schema.py`'s existing flat envelope shape; it does not collide with the existing top-level `source: "hook"|"tail"|"tracecap"` kind discriminator.

   **Net effect:** the adapter's lineage handling becomes a straight **passthrough for both sinks** (read `agent_id`/`spawn_depth`/`parent_tool_use_id` directly off whichever envelope) — simpler than the original, incorrect join design, not more complex; Occam's Razor holds better after the correction, not worse. This is also why the fix is non-optional, not a nice-to-have: `capture-test-plan.md`'s parity diff (`A0_6`) compares legacy's `source.agent_id/spawn_depth/parent_tool_use_id` against tracecap's equivalent for the same session — parity cannot pass while tracecap emits none of these fields, so lineage exposure was already an implicit precondition of the cutover gate even before this correction made it explicit.

   **Known edge case, tolerated not solved:** if a subagent's `.meta.json` sidecar has not yet been written when the tailer first pulls its `.jsonl` (a race in the same class as the already-documented `#15813` transcript-flush race tolerated elsewhere in `tailer.py`), the earliest lines for that source ship with null lineage and are not retroactively backfilled. Acceptable under the same tolerant-retry philosophy already governing partial-line handling; flagged here, not blocking. (adapter-schema.md §0 finding 4, corrected in the same pass)
2. **Legacy sink is 2 physical files sharing ONE global seq counter.** `events.jsonl` (`rec:"marker"|"line"`) and `control.jsonl` (`rec:"control"`) are both required inputs for legacy replay; the adapter merge-sorts both by embedded `seq` — physical line order within either file alone is not session-true order. (adapter-schema.md §0 findings 1-2; sse-protocol.md §3.2)
3. **Legacy `raw` is not uniformly typed.** JSON-encoded string for `rec:"line"`, native object for `rec:"control"` — the adapter must `typeof raw === "string" ? JSON.parse(raw) : raw` before use; `DashEvent.raw` is always the parsed object form. (adapter-schema.md §0 finding 3)
4. **SSE `id:` format is `<sink>:<sessionId>:<seq>`** (or `<sink>:<sessionId>:stream:<lineNo>` for Plane-2 stream events) — `sink` is a required prefix, not optional, because the DUAL-RUN window means tracecap and legacy can observe the same `session_id` concurrently with independent, potentially colliding `seq` values. (sse-protocol.md §2)
5. **tracedeck's tailer is a read-only downstream consumer that owns its own cursor and never touches `.offsets.json`.** No shared state file between tracecap (writer) and tracedeck (reader); this closes unknowns.md #7 by ownership boundary, not by new locking. Any future persisted resume-checkpoint tracedeck wants must be a new file it exclusively owns (e.g. `.tracedeck-cursor.json`), never `.offsets.json`. (ADR-capture-port.md §3; sse-protocol.md §4 — both specialists independently arrived at the identical ruling, cross-checked, no conflict)
6. **tracecap is currently 100% inert on Windows**, not crashing — `writer.py:14`'s unconditional `import fcntl` raises `ImportError`, swallowed by `trace_entry.py`'s fail-open `except Exception: return 0`, producing zero error signal while silently capturing nothing. Phase 3's A0 lane (tracecap Port Engineer) is what takes this from zero to live; every other Phase 3 lane that references "the tracecap sink" is describing a target state, not a current one. (ADR-capture-port.md §1)
7. **The tracecap test harness is `python platform\claude\hooks\tracecap\tests\test_tracecap.py`, not pytest.** The suite's `test_*` functions take a positional `tmp` argument supplied by its own `main()`/`tempfile.TemporaryDirectory()` harness; pytest has no fixture literally named `tmp` and would error on collection for every test. Exit code 0 = pass. Any Phase 3/4/5 gate item that says "pytest" is wrong and must be read as this invocation. (capture-test-plan.md §1 — corrects the plan baseline's assumed `python -m pytest ... -v` invocation)

---

## 4. Adjudicated conflict — OTel env enablement timing decoupled from hook cutover

**Disagreement found:** `otel-env-matrix.md` §"Where exactly — sync mechanics" bundles the OTel `env` block into "the same sync pass" as `ADR-hook-migration.md`'s hook cutover (Phase C, gated on 3/3 parity), reasoning that this yields "exactly one live-settings edit event to roll back." Taken literally, this means the Grafana lane's telemetry cannot be verified until *after* tracecap's dual-run parity is proven — but the plan's task DAG (and this document's task-dag.md) runs the Grafana Stack Engineer in parallel with the tracecap Port Engineer from Phase 3 day one, and TRC-003 gate item 5 (OTel spans queryable, metrics populated) has no stated dependency on hook cutover.

**Ruling (Lead Architect):** decouple. The OTel `env` block is applied to the SSoT file **at Phase 3 start**, independent of and prior to the hook migration's DUAL-RUN/PARITY/CUTOVER sequence — it touches an unrelated top-level `env` key in the same JSON file, not the `hooks` block ADR-hook-migration governs, so there is no technical coupling, only an operational-tidiness argument that no longer holds once the symlink fact (top of this document) is accounted for: because the live file is a symlink, not a copy, "one sync pass" saves no actual synchronization step — every edit to the SSoT file is already atomically live, whether it's one key or ten. Each edit (hook entries, OTel env block) gets its own timestamped backup before it lands, independently, so each is independently revertible. This unblocks the Grafana Stack Engineer to enable telemetry and start validating TraceQL/Prometheus queries from day one of Phase 3, matching the task DAG's actual parallel structure instead of silently gating it behind tracecap's multi-session parity window. Recorded here as the design-of-record; `otel-env-matrix.md` and `ADR-hook-migration.md` are both correct on their own terms and require no edits — this ruling only resolves the sequencing question neither fully addressed in combination.

No other cross-specialist disagreements were found. ADR-capture-port.md §3 and sse-protocol.md §4 reached the identical offset-ownership ruling independently — convergence, not conflict. Every `.env` port assigned by the Grafana/OTel Architect and the plan baseline for the server/web ports are non-overlapping and confirmed >10000 (see env-ssot.md).

---

## 5. Residual risks for the Overseer

- **Dirty tree on `feat/tracedeck`.** `git status` shows `settings/global/claude-settings.json` modified and `docs/blackboard/` untracked, on a branch already checked out. Per the plan's Execution Notes this must be committed/stashed and reconciled before Phase 3's A0 lane starts editing the same file for DUAL-RUN wiring — flagged, not resolved here (read-only scope).
- **PromQL metric names: only 2 of 8 metrics dashboard panels are primary-source-confirmed** (`claude_code_cost_usage_USD_total`, `claude_code_token_usage_tokens_total` — the latter reused by panels #2 and #3 sliced differently). The remaining 6 are pattern-derived from the OTel Collector's dot-to-underscore/unit-suffix convention and unverified against a live Prometheus instance. TRC-003's Grafana Stack Engineer must verify each via Grafana Explore's metric browser before the metrics dashboard JSON is considered final (grafana-dashboards-plan.md §a).
- **Grafana version skew** (targeting standalone 13.1.0 semantics on otel-lgtm's bundled v13.0.1) — low-medium risk, classic file provisioning is historically stable across this skew but untested for this specific pair (unknowns.md #6).
- **Issue #53954 (won't-fix)** means the Tempo traces dashboard's "recent interactions"/waterfall-drill-in panels will show nothing for any observed session invoked via Agent-SDK/stream-json — this is expected degradation, not a bug, but TRC-006's Telemetry Persona must confirm the degradation matches this documented expectation rather than flag it as a defect.
- **otel-lgtm is upstream-scoped dev/demo/test only** — accepted for V1's single local host, hard blocker for any future hosted/shared deployment (ADR-grafana.md, out of scope here).
- **Double-capture cost during DUAL-RUN** (2x Python process spawns per hook event) is bounded and time-boxed to the parity window (≥3 sessions), per ADR-hook-migration.md §5 — acceptable, not free; Live-Capture Sentinel should note actual wall-clock hook latency during this window in case it's worse in practice than the "tens of milliseconds" estimate.
