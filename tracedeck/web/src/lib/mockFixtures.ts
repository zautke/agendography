import type { AgentLineage, DashEvent, SourceRef, TranscriptIdx } from "../types/dashEvent";

/** Mock-first data source (BUILD instructions): tracedeck's server/tracecap
 *  are not live yet, so the UI is proven against (a) the 5 real worked
 *  examples in contracts/adapter-schema.md §3 verbatim, and (b) a synthetic
 *  seed for a live tracecap session, grounded in the real concurrent-subagent
 *  shape ux-plan.md §"(a)" cites from this program's own session
 *  (agents a13b541b0c40cb4f7 "Explore" and a7b69876ff74b8365 "general-purpose",
 *  spawn_depth 1) — plus one synthetic depth-2 sub-subagent to prove nesting. */

export const LEGACY_SESSION_ID = "dd5c43dc-3158-4d91-bacc-24a1457ba1fa";
export const TRACECAP_SESSION_ID = "b3c3c162-bbac-405c-af15-b2216f373725";

interface BuildOpts {
  sink: DashEvent["sink"];
  sessionId: string;
  seq: number;
  ts: string;
  kind: DashEvent["kind"];
  event: string | null;
  toolName?: string | null;
  cwd?: string | null;
  permissionMode?: string | null;
  agent?: AgentLineage;
  idx?: TranscriptIdx | null;
  source?: SourceRef | null;
  raw: unknown;
}

const ROOT_AGENT: AgentLineage = { id: null, depth: 0, parentToolUseId: null };

function ev(o: BuildOpts): DashEvent {
  return {
    schemaV: 1,
    sink: o.sink,
    sessionId: o.sessionId,
    seq: o.seq,
    ts: o.ts,
    kind: o.kind,
    event: o.event,
    toolName: o.toolName ?? null,
    cwd: o.cwd ?? null,
    permissionMode: o.permissionMode ?? null,
    agent: o.agent ?? ROOT_AGENT,
    idx: o.idx ?? null,
    source: o.source ?? null,
    raw: o.raw,
  };
}

/** §3 of adapter-schema.md, verbatim field values. */
export function legacyWorkedExamples(): DashEvent[] {
  const sink = "legacy" as const;
  const sessionId = LEGACY_SESSION_ID;
  return [
    ev({
      sink,
      sessionId,
      seq: 2,
      ts: "2026-07-04T02:13:26Z",
      kind: "marker",
      event: "reconcile",
      raw: { trace_v: 1, rec: "marker", seq: 2, session_id: sessionId, captured_at: "2026-07-04T02:13:26Z", marker: "reconcile", note: "global_sweep" },
    }),
    ev({
      sink,
      sessionId,
      seq: 69,
      ts: "2026-07-04T02:21:44Z",
      kind: "line",
      event: "user",
      cwd: "C:\\Users\\me\\dev\\harness",
      agent: { id: "adotnet-sota-8c44baf33ed0f5aa", depth: 1, parentToolUseId: null },
      idx: { type: "user", uuid: "b7c30c91-8214-4cd9-b5db-3c144566b628", parentUuid: null, slug: "use-kb-prime-use-superpowers-shiny-shannon", isSidechain: true },
      source: { path: "...\\subagents\\agent-adotnet-sota-8c44baf33ed0f5aa.jsonl", offset: 0, len: 2583, lineNo: null },
      raw: {
        parentUuid: null,
        isSidechain: true,
        type: "user",
        message: { role: "user", content: [{ type: "text", text: "Investigate the /dotnet build output for warnings" }] },
        uuid: "b7c30c91-8214-4cd9-b5db-3c144566b628",
        cwd: "C:\\Users\\me\\dev\\harness",
        slug: "use-kb-prime-use-superpowers-shiny-shannon",
      },
    }),
    ev({
      sink,
      sessionId,
      seq: 1978,
      ts: "2026-07-04T07:25:19Z",
      kind: "hook",
      event: "PreToolUse",
      toolName: "Read",
      cwd: "C:\\Users\\me\\dev\\harness\\client",
      permissionMode: "bypassPermissions",
      raw: { session_id: sessionId, cwd: "C:\\Users\\me\\dev\\harness\\client", hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: "C:\\Users\\me\\dev\\harness\\client\\vite.config.ts" }, tool_use_id: "toolu_01EvKVnjCZKNPCVuibvHx4UZ" },
    }),
    ev({
      sink,
      sessionId,
      seq: 1979,
      ts: "2026-07-04T07:25:21Z",
      kind: "hook",
      event: "PostToolUse",
      toolName: "Read",
      cwd: "C:\\Users\\me\\dev\\harness\\client",
      permissionMode: "bypassPermissions",
      raw: {
        session_id: sessionId,
        tool_name: "Read",
        tool_input: { file_path: "C:\\Users\\me\\dev\\harness\\client\\vite.config.ts" },
        tool_response: { type: "text", file: { filePath: "C:\\Users\\me\\dev\\harness\\client\\vite.config.ts", content: "import { defineConfig } from 'vite'\nexport default defineConfig({})\n", numLines: 8 } },
        tool_use_id: "toolu_01EvKVnjCZKNPCVuibvHx4UZ",
        duration_ms: 34,
      },
    }),
    ev({
      sink,
      sessionId,
      seq: 241,
      ts: "2026-07-04T03:08:45Z",
      kind: "line",
      event: "assistant",
      cwd: "C:\\Users\\me\\dev\\harness",
      idx: { type: "assistant", uuid: "4401e537-3b1f-4f2c-a53d-c5aab6cb92ee", parentUuid: "93dddef5-cbea-4321-9558-51e0c250cfc8", slug: "use-kb-prime-use-superpowers-shiny-shannon", isSidechain: false },
      source: { path: "...dd5c43dc-3158-4d91-bacc-24a1457ba1fa.jsonl", offset: 429627, len: 2639, lineNo: null },
      raw: {
        parentUuid: "93dddef5-cbea-4321-9558-51e0c250cfc8",
        isSidechain: false,
        message: { model: "claude-fable-5", role: "assistant", content: [{ type: "thinking", thinking: "", signature: "CAISvwcKYg..." }] },
        type: "assistant",
        uuid: "4401e537-3b1f-4f2c-a53d-c5aab6cb92ee",
        cwd: "C:\\Users\\me\\dev\\harness",
      },
    }),
    ev({
      sink,
      sessionId,
      seq: 9187,
      ts: "2026-07-05T20:51:40Z",
      kind: "hook",
      event: "SessionEnd",
      cwd: "C:\\Users\\me\\dev\\harness",
      raw: { session_id: sessionId, cwd: "C:\\Users\\me\\dev\\harness", prompt_id: "2cfb22d5-be3a-4171-af39-cb2982ef935a", hook_event_name: "SessionEnd", reason: "prompt_input_exit" },
    }),
  ];
}

const T0 = Date.parse("2026-07-07T12:00:00Z");
function ts(offsetMs: number): string {
  return new Date(T0 + offsetMs).toISOString();
}

const EXPLORE_AGENT_ID = "a13b541b0c40cb4f7";
const GP_AGENT_ID = "a7b69876ff74b8365";
const SUBSUB_AGENT_ID = "c9f18e2b5a0d3f61a";
const TASK_EXPLORE_TOOL_USE_ID = "toolu_task_explore_001";
const TASK_GP_TOOL_USE_ID = "toolu_task_gp_002";
const TASK_SUBSUB_TOOL_USE_ID = "toolu_task_subsub_003";
const CWD = "C:\\Users\\me\\trace-capture-implementation-q2le8e";

/** Seed events for the live tracecap-sink session — replayed once at connect,
 *  then buildTracecapLiveTailBatch() appends more on the same timeline. */
export function buildTracecapSeed(): DashEvent[] {
  const sink = "tracecap" as const;
  const sessionId = TRACECAP_SESSION_ID;
  let seq = 1;
  const next = () => seq++;

  const events: DashEvent[] = [];

  events.push(
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(0),
      kind: "hook",
      event: "SessionStart",
      cwd: CWD,
      raw: { session_id: sessionId, cwd: CWD, hook_event_name: "SessionStart" },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(400),
      kind: "hook",
      event: "PreToolUse",
      toolName: "Read",
      cwd: CWD,
      raw: { session_id: sessionId, cwd: CWD, hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: `${CWD}\\docs\\blackboard\\tracedeck\\phase-2\\ux-plan.md` }, tool_use_id: "toolu_read_uxplan" },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(650),
      kind: "hook",
      event: "PostToolUse",
      toolName: "Read",
      cwd: CWD,
      raw: { session_id: sessionId, tool_name: "Read", tool_response: { type: "text", file: { numLines: 85 } }, tool_use_id: "toolu_read_uxplan", duration_ms: 41 },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(700),
      kind: "line",
      event: "assistant",
      cwd: CWD,
      raw: { isSidechain: false, type: "assistant", message: { model: "claude-fable-5", role: "assistant", content: [{ type: "thinking", thinking: "The lane model needs two concurrent subagents rendered as thread-panels, not columns. Let me dispatch Explore and a general-purpose scan in parallel.", signature: "sig_root_001" }] }, uuid: "uuid-root-think-1" },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(900),
      kind: "hook",
      event: "PreToolUse",
      toolName: "Task",
      cwd: CWD,
      raw: { session_id: sessionId, cwd: CWD, hook_event_name: "PreToolUse", tool_name: "Task", tool_input: { subagent_type: "Explore", description: "Map dashboard component inventory" }, tool_use_id: TASK_EXPLORE_TOOL_USE_ID },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(950),
      kind: "hook",
      event: "PreToolUse",
      toolName: "Task",
      cwd: CWD,
      raw: { session_id: sessionId, cwd: CWD, hook_event_name: "PreToolUse", tool_name: "Task", tool_input: { subagent_type: "general-purpose", description: "Audit contracts for schema drift", effort: "xhigh" }, tool_use_id: TASK_GP_TOOL_USE_ID },
    }),
  );

  // --- Explore agent (depth 1), concurrent with general-purpose below ---
  const exploreAgent: AgentLineage = { id: EXPLORE_AGENT_ID, depth: 1, parentToolUseId: TASK_EXPLORE_TOOL_USE_ID };
  events.push(
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(1100),
      kind: "line",
      event: "user",
      cwd: CWD,
      agent: exploreAgent,
      idx: { type: "user", uuid: "uuid-explore-user", parentUuid: null, slug: "tracedeck-web", isSidechain: true },
      source: { path: "subagents\\agent-a13b541b0c40cb4f7.jsonl", offset: 0, len: 512, lineNo: 0 },
      raw: { isSidechain: true, type: "user", message: { role: "user", content: [{ type: "text", text: "Map dashboard component inventory" }] }, uuid: "uuid-explore-user", agentId: EXPLORE_AGENT_ID },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(1300),
      kind: "hook",
      event: "PreToolUse",
      toolName: "Grep",
      agent: exploreAgent,
      raw: { tool_name: "Grep", tool_input: { pattern: "SessionList|EventLane|Inspector" }, tool_use_id: "toolu_explore_grep" },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(1550),
      kind: "hook",
      event: "PostToolUse",
      toolName: "Grep",
      agent: exploreAgent,
      raw: { tool_name: "Grep", tool_response: { matches: 12 }, tool_use_id: "toolu_explore_grep", duration_ms: 210 },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(1600),
      kind: "hook",
      event: "PreToolUse",
      toolName: "Task",
      agent: exploreAgent,
      raw: { tool_name: "Task", tool_input: { subagent_type: "general-purpose", description: "Cross-check Waterfall precedent (mesaglio/otel-front)" }, tool_use_id: TASK_SUBSUB_TOOL_USE_ID },
    }),
  );

  // --- Sub-subagent (depth 2), spawned by Explore — proves nested slide-over ---
  const subsubAgent: AgentLineage = { id: SUBSUB_AGENT_ID, depth: 2, parentToolUseId: TASK_SUBSUB_TOOL_USE_ID };
  events.push(
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(1750),
      kind: "line",
      event: "user",
      agent: subsubAgent,
      idx: { type: "user", uuid: "uuid-subsub-user", parentUuid: null, slug: "tracedeck-web", isSidechain: true },
      raw: { isSidechain: true, type: "user", message: { role: "user", content: [{ type: "text", text: "Cross-check Waterfall precedent" }] }, uuid: "uuid-subsub-user" },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(1900),
      kind: "line",
      event: "assistant",
      agent: subsubAgent,
      raw: { isSidechain: true, type: "assistant", message: { role: "assistant", content: [{ type: "thinking", thinking: "otel-front's row/bar positioning is the closest layout reference; no dependency to adopt.", signature: "sig_subsub_001" }] }, uuid: "uuid-subsub-think" },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(2050),
      kind: "hook",
      event: "PreToolUse",
      toolName: "WebFetch",
      agent: subsubAgent,
      raw: { tool_name: "WebFetch", tool_input: { url: "https://github.com/mesaglio/otel-front" }, tool_use_id: "toolu_subsub_fetch" },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(2400),
      kind: "hook",
      event: "PostToolUse",
      toolName: "WebFetch",
      agent: subsubAgent,
      raw: { tool_name: "WebFetch", tool_response: { type: "text", excerpt: "Row/bar waterfall layout, no maintained package." }, tool_use_id: "toolu_subsub_fetch", duration_ms: 340 },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(2450),
      kind: "hook",
      event: "PostToolUse",
      toolName: "Task",
      agent: exploreAgent,
      raw: { tool_name: "Task", tool_response: { type: "text", summary: "Confirmed: adopt layout pattern only." }, tool_use_id: TASK_SUBSUB_TOOL_USE_ID, duration_ms: 850 },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(2460),
      kind: "hook",
      event: "SubagentStop",
      agent: exploreAgent,
      raw: { hook_event_name: "SubagentStop", tool_use_id: TASK_SUBSUB_TOOL_USE_ID, last_assistant_message: "Confirmed: adopt otel-front's layout pattern only, no dependency." },
    }),
  );

  // --- general-purpose agent (depth 1), concurrent with Explore above ---
  const gpAgent: AgentLineage = { id: GP_AGENT_ID, depth: 1, parentToolUseId: TASK_GP_TOOL_USE_ID };
  events.push(
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(1150),
      kind: "line",
      event: "user",
      agent: gpAgent,
      idx: { type: "user", uuid: "uuid-gp-user", parentUuid: null, slug: "tracedeck-web", isSidechain: true },
      raw: { isSidechain: true, type: "user", message: { role: "user", content: [{ type: "text", text: "Audit contracts for schema drift" }] }, uuid: "uuid-gp-user" },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(1400),
      kind: "hook",
      event: "PreToolUse",
      toolName: "Bash",
      agent: gpAgent,
      raw: { tool_name: "Bash", tool_input: { command: "rg -n 'rec\":\"control' events.jsonl | wc -l" }, tool_use_id: "toolu_gp_bash" },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(1900),
      kind: "hook",
      event: "PostToolUse",
      toolName: "Bash",
      agent: gpAgent,
      raw: { tool_name: "Bash", tool_response: { type: "text", stdout: "105\n" }, tool_use_id: "toolu_gp_bash", duration_ms: 480 },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(2500),
      kind: "hook",
      event: "PreToolUse",
      toolName: "Write",
      agent: gpAgent,
      raw: { tool_name: "Write", tool_input: { file_path: `${CWD}\\artifacts\\schema-drift-report.md` }, tool_use_id: "toolu_gp_write" },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(2600),
      kind: "hook",
      event: "PostToolUse",
      toolName: "Write",
      agent: gpAgent,
      raw: { tool_name: "Write", tool_response: { type: "text", filePath: `${CWD}\\artifacts\\schema-drift-report.md`, bytes: 2140 }, tool_use_id: "toolu_gp_write", duration_ms: 22 },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(2650),
      kind: "hook",
      event: "PostToolUse",
      toolName: "Task",
      raw: { tool_name: "Task", tool_response: { type: "text", summary: "3 schema mismatches found, all resolved in adapter-schema.md." }, tool_use_id: TASK_GP_TOOL_USE_ID, duration_ms: 1750 },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(2660),
      kind: "hook",
      event: "SubagentStop",
      raw: { hook_event_name: "SubagentStop", tool_use_id: TASK_GP_TOOL_USE_ID, last_assistant_message: "3 schema mismatches found, all resolved in adapter-schema.md." },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(2680),
      kind: "hook",
      event: "PostToolUse",
      toolName: "Task",
      raw: { tool_name: "Task", tool_response: { type: "text", summary: "Component inventory mapped, zero speculative components." }, tool_use_id: TASK_EXPLORE_TOOL_USE_ID, duration_ms: 1780 },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(2690),
      kind: "hook",
      event: "SubagentStop",
      raw: { hook_event_name: "SubagentStop", tool_use_id: TASK_EXPLORE_TOOL_USE_ID, last_assistant_message: "Component inventory mapped, zero speculative components." },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(2750),
      kind: "line",
      event: "assistant",
      cwd: CWD,
      raw: { isSidechain: false, type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Both subagents landed. Component inventory and schema audit are in. Building the lane model next." }] }, uuid: "uuid-root-text-1" },
    }),
    ev({
      sink,
      sessionId,
      seq: next(),
      ts: ts(2780),
      kind: "line",
      event: "attachment",
      cwd: CWD,
      raw: { attachment: { type: "deferred_tools_delta" }, count: 12 },
    }),
  );

  return events;
}

let liveSeqCounter = 1000;

/** One more incremental event, appended on an interval by mockStream.ts to
 *  prove the live-tailing / follow-pill behavior without a real backend. */
export function buildTracecapLiveTailEvent(): DashEvent {
  const seq = liveSeqCounter++;
  const messages = [
    "Reading design-tokens.md to confirm WCAG ratios.",
    "Wiring the SSE client's reconnect Last-Event-ID handling.",
    "Building the Waterfall's positioned-div bar layout.",
    "Checking the ring buffer cap against a 6000-event session.",
    "Verifying the follow-pill appears after scroll-up.",
  ];
  const text = messages[seq % messages.length] ?? messages[0]!;
  return ev({
    sink: "tracecap",
    sessionId: TRACECAP_SESSION_ID,
    seq,
    ts: new Date().toISOString(),
    kind: "line",
    event: "assistant",
    cwd: CWD,
    raw: { isSidechain: false, type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] }, uuid: `uuid-live-${seq}` },
  });
}
