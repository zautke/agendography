# tracedeck V1 — UX Plan (TRC-002, Dashboard UX Architect)

Grounded against real capture output: `C:\Users\me\.claude-traces\b3c3c162-bbac-405c-af15-b2216f373725\` (this program's own session — has 2 concurrent subagents, spawn_depth 1, one `Explore` + one unnamed `general-purpose`). Fields cited below (`source.kind`, `spawn_depth`, `agent_id`, `parent_tool_use_id`, `tool_use_id`, `last_assistant_message`, `effort.level`, `isSidechain`, `attachment.type`) are read directly from `events.jsonl`/`control.jsonl`/`manifest.json`, not assumed. All components bind to the normalized `DashEvent` the Stream Contract Architect is freezing in parallel (`{sink, session_id, seq, ts, kind, event?, agent{id,depth,parent_tool_use_id}?, idx?, raw}`) — this plan treats that shape as given.

## Routes (3, no more)

| Route | Purpose | Primary components |
|---|---|---|
| `/` | Session list — find the session, esp. the live one | `SessionList` |
| `/session/:id` | Lanes + Inspector (default) or Timeline + Inspector (toggle) | `EventLane`, `AgentLanes`, `Inspector`, `MarkerTimeline`, `ActivityStrip`, `Waterfall` |
| `/grafana` | Embedded OTel lane (metrics + traces, near-real-time) | iframe only, no custom components |

No 4th route for "artifacts" or "settings" — artifacts are a panel inside the Inspector (per-event, contextual), not a standalone browse-everything screen; there is no cross-session settings surface needed for V1.

---

## (a) Lane model — the hard problem

**Decision: thread-panel, not indent-columns.** Horizontal indentation per `spawn_depth` does not scale — this session alone has depth-1 agents `a13b541b0c40cb4f7` (Explore) and `a7b69876ff74b8365` (general-purpose, effort `xhigh`) running concurrently, and TRC-003/004/005/006 rosters spawn 7-10 agents per phase. A column-per-agent or indent-per-depth layout would blow past screen width on session 2 already.

Instead:
- **Main lane (`EventLane`)** renders only `spawn_depth: 0` (`source.kind: "session"`) events, full width, virtualized (TanStack Virtual, `anchorTo:'end'`).
- Every `Task`-tool invocation in the main lane (the `PreToolUse`/`PostToolUse` pair with `tool_name: "Task"`) renders as a **subagent card** inline at that point in the timeline — collapsed by default, showing: agent type/name, live status dot, elapsed time, and (once available) `last_assistant_message` as a one-line running summary. This field is not hypothetical — it's populated today on real `SubagentStop` control markers (e.g. `"last_assistant_message":"Inspecting .agents and dev directories"`), and control markers stream *before* the subagent's own transcript lines finish tailing, so the card can show a live one-liner even mid-run once the adapter surfaces the same field from the last tailed line.
- Clicking the card opens **`AgentLanes`**: a slide-over panel (right-to-left, ~55% viewport width, pushes `Inspector` out temporarily) containing that agent's own virtualized lane, keyed by `agent_id`. If that agent itself spawned a sub-subagent (`spawn_depth: 2`, a real shape the schema already supports via `parent_tool_use_id` chaining), its Task cards nest the *same* pattern one level in — a thread inside a thread, not a wider column. Depth is communicated with a small `D{n}` chip on the card, not indentation, so nesting depth is legible at any depth without layout cost.
- This is the direct fix for "no infinite horizontal sprawl": width is constant regardless of depth or fan-out; depth is navigated, not spatially encoded.

**Thinking vs. tool vs. text — visual distinction, not just font:**
- **Thinking** (`message.content[].type: "thinking"`, confirmed present verbatim in sampled events, including cases where `thinking` text is empty but a `signature` exists — i.e. redacted/summarized thinking is a real state the UI must handle): rendered as a dim, collapsed-by-default block with a violet left-border stripe + `THINKING` label chip (never color alone — see tokens). Empty-but-signed thinking renders as `[redacted thinking — signed]` rather than a blank box, so it's distinguishable from a bug.
- **Tool calls**: a `PreToolUse`/`PostToolUse` pair (joined client-side on `tool_use_id`, a real field on both control markers) collapses into **one row** — tool name badge, status dot (`running` while only `PreToolUse` seen, else `success`/`failed` from `tool_response`), one-line param preview. This row is what the `Waterfall` is built from (see (e)).
- **Assistant text**: plain prose, no tint, normal line-height — the "unmarked" case, so tinted rows read as exceptions against a neutral background rather than everything competing for attention.
- **Attachments** (`attachment.type: "deferred_tools_delta" | "skill_listing"`, real, verbatim in sampled data): rendered as a small system-notice row (neutral gray, monospace summary — e.g. "12 tools added" rather than dumping the full tool-name array inline); full content available via Inspector → Raw.

## (b) Follow / pause / scrub — one state machine, three states

`live → paused → scrubbing`, single source of truth per open `EventLane`/`AgentLanes` instance:

- **live** (default on open for an active session): `anchorTo:'end'` + `followOnAppend`. New rows append and the view sticks to bottom.
- **paused**: entered automatically the instant the user scrolls up past a small threshold (no separate deliberate "pause" click required — scrolling *is* pausing, matching chat-app convention the operator persona will already know). While paused, incoming events keep arriving into the store (never dropped) and a floating pill appears bottom-right: `● N new — Jump to live`. Clicking it, or manually scrolling to the true bottom, re-enters live. An explicit keyboard-reachable "Follow" toggle button sits in the lane header for the Access Persona's keyboard-only pass (scrolling alone is not a substitute for a focusable control).
- **scrubbing**: entered by dragging the `ActivityStrip` (uPlot time cursor) or clicking a point on `MarkerTimeline`. This seeks the virtualized list to an arbitrary offset and always forces `paused` — scrubbing never auto-resumes live, by design, since a user who just navigated to a historical point almost certainly wants to read it, not get yanked back to the tail mid-thought.

Historical (ended) sessions open directly in `paused` at the last event — there is no "live" to default to, and no `Jump to live` pill (it's replaced with nothing, not a disabled ghost control — Occam's razor, don't show controls with no action).

## (c) Inspector — selection-drives-detail, one model everywhere

Fixed right-side panel (not modal — stays mounted so keyboard focus order is stable for the Access Persona). Selecting **any** row in `EventLane`, `AgentLanes`, or a bar in `Waterfall` drives the same Inspector instance. Tabs, shown only when applicable to the selected row's `kind` (no empty tabs):

1. **Payload** — `tool_input`/`tool_response` as a `react-json-view-lite` tree; when a value is a code/diff string, render via `shiki` (lazy-loaded) instead of a JSON leaf. This is the default tab for tool rows.
2. **Raw** — the verbatim envelope (`raw` field), monospace, copy-to-clipboard. Always present, on every row type including markers and thinking — this is the concrete expression of Plane 3's "100% content fidelity, no truncation" value prop from the research memo; if the pretty view ever looks wrong, Raw is the ground truth one click away.
3. **Artifacts** — only when the tool's response references a captured file under the session's `artifacts/` dir. Lists filename + size + preview (image inline, text via shiki, else download link). This *is* `ArtifactsBrowser` — it is not a separate route, because artifacts are only ever meaningful in the context of the tool call that produced them.
4. **Subagent** — only on a `Task` row: shortcut into `AgentLanes` for that spawn, same panel described in (a).

`MarkerTimeline` (compaction, session start/end, `SubagentStart`/`SubagentStop`) sits as a slim horizontal strip above `EventLane`, independent of Inspector selection — clicking a marker scrolls+highlights the lane at that point (forces `scrubbing`) rather than opening Inspector, since markers carry metadata (e.g. `stop_hook_active`, `background_tasks`) better shown as a small tooltip on hover than a full panel.

## (d) Session list

Columns, in order: live badge · project (decoded from `project_hash`) · started · duration · event count (`seq`) · agent count (badge, from `manifest.sources` minus the `session` entry) · last activity (`last_assistant_message` from the most recent control marker, or the session's own last line if no subagent is active) · sink badge (tracecap `TRACE_DIR` = primary vs legacy `TRACE_ROOT` — both sinks are real and coexist per the dual-run hook migration, so both must be discoverable, tagged, never merged silently).

- **Live badge**: pulsing dot, computed from `last_sync_at`/manifest heartbeat freshness (not a guess — the manifest already timestamps this on every reconcile). Live rows sort to the top always, regardless of the chosen sort order, and get a subtle accent-colored left border — this is explicitly "the entry point to watch the session capturing RIGHT NOW" the program's primary objective depends on being findable in under 2 seconds of looking at the screen.
- **Sort**: default = most recent activity; alternates = started time, event count (surfaces the biggest/busiest sessions, useful for the Saboteur/perf touchpoints later).
- **Empty state**: no sessions in either sink yet → short instructional copy ("tracecap watches your Claude Code sessions automatically — start one to see it appear here") plus the two sink paths shown literally, since tracecap is a passive observer with nothing to click to "start" from inside tracedeck itself.

## (e) Waterfall — where it lives

Not a route, not buried in a single agent's thread either — it is the second top-level view of `/session/:id`, reached via a two-item segmented control in the session header: **Lanes | Timeline**. `Timeline` renders `Waterfall`: one shared wall-clock x-axis, y-axis swimlanes stacked main-agent-first then subagents in spawn order (not alphabetical — spawn order tells the story of what kicked off what), each bar = one `PreToolUse`→`PostToolUse` pair (start = Pre timestamp, end = Post timestamp, width = duration, color = status token). This is the natural home for a *session-wide* view of concurrency — e.g. this program's own session shows the Explore and general-purpose subagents' tool calls overlapping in real wall-clock time, which no single per-agent thread view can show. Clicking a bar selects it and drives Inspector exactly like a lane row (same model as (c) — one selection contract, not a special case).

Hand-roll per phase-1 finding (~150 LOC, rows via TanStack Virtual, bars as positioned divs) — confirmed no maintained React library exists for this.

---

## Precedent verdicts (from TRC-001 research-memo.md §7 and raw-memo-frontend.md §4)

| Precedent | Verdict | Why |
|---|---|---|
| `delexw/claude-code-trace` | **Adapt concept only** | Closest analog (live-tail viewer), but Tauri2 desktop app targeting `~/.claude/projects`, not tracecap's hook-envelope sink — the "watch a JSONL grow live" interaction idea transfers, no code does. |
| `mesaglio/otel-front` | **Adopt layout pattern** | React+Vite waterfall/flamegraph — its row/bar positioning approach is the basis for the hand-rolled `Waterfall` in (e); not a dependency, a layout reference. |
| `d-kimuson/claude-code-viewer` | **Adapt as validation** | Confirms SSE+WS live-monitoring for Claude Code data is a proven pattern in the wild — increases confidence in the chosen transport, contributes no reusable UI. |
| `jhlee0409/claude-code-history-viewer`, `badlogic/lemmy claude-trace` | **Avoid** | Target `~/.claude/projects` transcripts or API-proxy logs; no `spawn_depth`/subagent-lineage concept to borrow. |
| `winfunc/opcode` | **Avoid (code); note (concept)** | 20k★ full GUI with timelines/checkpoints/agents — worth noting its "agent count" surfacing on a session-list-like view as a validated idea (reflected in `SessionList`'s agent-count badge above), but architecturally unrelated (different capture model entirely). |

**Net finding, unchanged from phase 1: no existing project renders a tracecap-style hook-envelope sink with first-class `spawn_depth` nesting.** The lane model in (a) is original design, not a port of any precedent.

## Component inventory (maps 1:1 to plan baseline, no additions)

`SessionList`, `EventLane`, `AgentLanes`, `Inspector`, `MarkerTimeline`, `ArtifactsBrowser` (lives inside Inspector, not standalone), `ActivityStrip` (uPlot events/s, drives scrub), `Waterfall`. Zero speculative components — every one above maps to a data need already evidenced in real captured sessions.
