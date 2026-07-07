import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  legacyToDashEvent,
  mergeLegacyEnvelopes,
  parseLegacyLine,
  tracecapStreamToDashEvent,
  tracecapToDashEvent,
  type LegacyEnvelope,
} from "../src/adapter.js";
import { DashEvent } from "../src/types.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, "fixtures", "legacy");

/** legacyToDashEvent/tracecapToDashEvent now return `DashEvent | null` (min1 +
 *  M1 guards). None of the fixtures/inline records below are expected to be
 *  rejected — this narrows the type for the rest of each test after asserting
 *  that expectation. */
function expectNotNull<T>(value: T | null): T {
  expect(value).not.toBeNull();
  if (value === null) throw new Error("expected a non-null DashEvent");
  return value;
}

function readLines(sessionId: string, file: string): string[] {
  return readFileSync(path.join(fixturesDir, sessionId, file), "utf8")
    .split("\n")
    .filter((l) => l.length > 0);
}

describe("legacy adapter — worked examples (adapter-schema.md §3, real data)", () => {
  it("3.1 marker: whole record becomes DashEvent.raw (no inner raw key)", () => {
    const line =
      '{"trace_v":1,"rec":"marker","seq":2,"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","captured_at":"2026-07-04T02:13:26Z","marker":"reconcile","note":"global_sweep"}';
    const env = parseLegacyLine(line, "events");
    expect(env).not.toBeNull();
    const dashEvent = expectNotNull(legacyToDashEvent(env as LegacyEnvelope));
    expect(dashEvent).toMatchObject({
      schemaV: 1,
      sink: "legacy",
      sessionId: "dd5c43dc-3158-4d91-bacc-24a1457ba1fa",
      seq: 2,
      ts: "2026-07-04T02:13:26Z",
      kind: "marker",
      event: "reconcile",
      toolName: null,
      cwd: null,
      permissionMode: null,
      agent: { id: null, depth: 0, parentToolUseId: null },
      idx: null,
      source: null,
    });
    expect(dashEvent.raw).toEqual(JSON.parse(line));
  });

  it("3.2 transcript line with isSidechain:true: string raw is parsed, lineage hoisted from source", () => {
    const line = String.raw`{"trace_v":1,"rec":"line","seq":69,"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","captured_at":"2026-07-04T02:21:44Z","source":{"kind":"subagent","path":"C:\\subagents\\agent-adotnet-sota-8c44baf33ed0f5aa.jsonl","offset":0,"len":2583,"agent_id":"adotnet-sota-8c44baf33ed0f5aa","spawn_depth":1,"parent_tool_use_id":null},"raw":"{\"parentUuid\":null,\"isSidechain\":true,\"type\":\"user\",\"uuid\":\"b7c30c91-8214-4cd9-b5db-3c144566b628\",\"cwd\":\"C:\\\\Users\\\\me\\\\dev\\\\harness\",\"slug\":\"use-kb-prime-use-superpowers-shiny-shannon\"}","idx":{"type":"user","uuid":"b7c30c91-8214-4cd9-b5db-3c144566b628","parentUuid":null,"slug":"use-kb-prime-use-superpowers-shiny-shannon","isSidechain":true}}`;
    const env = parseLegacyLine(line, "events");
    const dashEvent = expectNotNull(legacyToDashEvent(env as LegacyEnvelope));

    expect(dashEvent.kind).toBe("line");
    expect(dashEvent.event).toBe("user");
    expect(dashEvent.cwd).toBe("C:\\Users\\me\\dev\\harness");
    expect(dashEvent.agent).toEqual({
      id: "adotnet-sota-8c44baf33ed0f5aa",
      depth: 1,
      parentToolUseId: null,
    });
    expect(dashEvent.idx).toEqual({
      type: "user",
      uuid: "b7c30c91-8214-4cd9-b5db-3c144566b628",
      parentUuid: null,
      slug: "use-kb-prime-use-superpowers-shiny-shannon",
      isSidechain: true,
    });
    // raw must be the parsed transcript object, not the double-encoded string.
    expect(typeof dashEvent.raw).toBe("object");
    expect((dashEvent.raw as Record<string, unknown>).isSidechain).toBe(true);
  });

  it("3.3 PreToolUse/PostToolUse control pair: tool_name/cwd hoisted from nested raw", () => {
    const pre =
      '{"trace_v":1,"rec":"control","seq":1978,"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","captured_at":"2026-07-04T07:25:19Z","event":"PreToolUse","permission_mode":"bypassPermissions","raw":{"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","cwd":"C:\\\\Users\\\\me\\\\dev\\\\harness\\\\client","hook_event_name":"PreToolUse","tool_name":"Read","tool_input":{"file_path":"vite.config.ts"},"tool_use_id":"toolu_01EvKVnjCZKNPCVuibvHx4UZ"}}';
    const env = parseLegacyLine(pre, "control");
    const dashEvent = expectNotNull(legacyToDashEvent(env as LegacyEnvelope));

    expect(dashEvent).toMatchObject({
      kind: "hook",
      event: "PreToolUse",
      toolName: "Read",
      cwd: "C:\\Users\\me\\dev\\harness\\client",
      permissionMode: "bypassPermissions",
      agent: { id: null, depth: 0, parentToolUseId: null },
      idx: null,
      source: null,
    });
  });

  it("3.5 SessionEnd control record", () => {
    const line =
      '{"trace_v":1,"rec":"control","seq":9187,"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","captured_at":"2026-07-05T20:51:40Z","event":"SessionEnd","reason":"prompt_input_exit","raw":{"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","cwd":"C:\\\\Users\\\\me\\\\dev\\\\harness","prompt_id":"2cfb22d5-be3a-4171-af39-cb2982ef935a","hook_event_name":"SessionEnd","reason":"prompt_input_exit"}}';
    const env = parseLegacyLine(line, "control");
    const dashEvent = expectNotNull(legacyToDashEvent(env as LegacyEnvelope));
    expect(dashEvent.kind).toBe("hook");
    expect(dashEvent.event).toBe("SessionEnd");
    expect(dashEvent.cwd).toBe("C:\\Users\\me\\dev\\harness");
  });
});

describe("mergeLegacyEnvelopes", () => {
  it("interleaves two seq-ordered arrays into one seq-ordered array (session-global seq spans both files)", () => {
    const events: LegacyEnvelope[] = [
      { file: "events", rec: "line", seq: 1, record: {} },
      { file: "events", rec: "line", seq: 3, record: {} },
      { file: "events", rec: "line", seq: 6, record: {} },
    ];
    const control: LegacyEnvelope[] = [
      { file: "control", rec: "control", seq: 2, record: {} },
      { file: "control", rec: "control", seq: 4, record: {} },
      { file: "control", rec: "control", seq: 5, record: {} },
    ];
    const merged = mergeLegacyEnvelopes(events, control);
    expect(merged.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("handles one array being empty", () => {
    const events: LegacyEnvelope[] = [{ file: "events", rec: "line", seq: 1, record: {} }];
    expect(mergeLegacyEnvelopes(events, []).map((e) => e.seq)).toEqual([1]);
    expect(mergeLegacyEnvelopes([], events).map((e) => e.seq)).toEqual([1]);
  });
});

describe("legacy adapter — real fixture data (dd5c43dc, has a subagent source)", () => {
  it("parses every line of the fixture, merges by global seq, and produces schema-valid DashEvents in ascending seq order", () => {
    const eventLines = readLines("dd5c43dc-3158-4d91-bacc-24a1457ba1fa", "events.jsonl");
    const controlLines = readLines("dd5c43dc-3158-4d91-bacc-24a1457ba1fa", "control.jsonl");

    const eventEnvs = eventLines
      .map((l) => parseLegacyLine(l, "events"))
      .filter((e): e is LegacyEnvelope => e !== null);
    const controlEnvs = controlLines
      .map((l) => parseLegacyLine(l, "control"))
      .filter((e): e is LegacyEnvelope => e !== null);

    expect(eventEnvs.length).toBe(eventLines.length);
    expect(controlEnvs.length).toBe(controlLines.length);

    const merged = mergeLegacyEnvelopes(eventEnvs, controlEnvs);
    const dashEvents = merged.map(legacyToDashEvent).filter((e): e is DashEvent => e !== null);
    // Sanity check: every real fixture record has a valid session_id and a
    // non-negative seq, so the min1/M1 guards above should reject nothing here.
    expect(dashEvents.length).toBe(merged.length);

    for (const e of dashEvents) {
      expect(() => DashEvent.parse(e)).not.toThrow();
    }
    const seqs = dashEvents.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));

    // Control records also carry lineage (their own top-level agent_id, e.g. the
    // SubagentStart hook at seq 66) — distinct from rec:"line"'s source.agent_id
    // (adapter-schema.md table row "agent_id (top-level) | control only").
    // Narrow to a transcript LINE to check idx, which is line-only.
    const subagentLine = dashEvents.find(
      (e) => e.agent.id === "adotnet-sota-8c44baf33ed0f5aa" && e.kind === "line",
    );
    expect(subagentLine).toBeDefined();
    expect(subagentLine?.agent.depth).toBe(1);
    expect(subagentLine?.idx?.isSidechain).toBe(true);

    const subagentHook = dashEvents.find(
      (e) => e.agent.id === "adotnet-sota-8c44baf33ed0f5aa" && e.kind === "hook",
    );
    expect(subagentHook).toBeDefined();
    expect(subagentHook?.idx).toBeNull();
  });
});

describe("tracecap adapter", () => {
  it("maps a hook envelope, kind=hook, root lineage", () => {
    const env = {
      v: 1,
      ts: "2026-07-07T00:00:00Z",
      seq: 5,
      session_id: "abc123",
      event: "PreToolUse",
      cwd: "C:\\work",
      permission_mode: "default",
      tool_name: "Read",
      source: "hook",
      raw: { tool_name: "Read" },
    };
    const dashEvent = expectNotNull(tracecapToDashEvent(env));
    expect(dashEvent).toMatchObject({
      sink: "tracecap",
      kind: "hook",
      event: "PreToolUse",
      cwd: "C:\\work",
      permissionMode: "default",
      toolName: "Read",
      agent: { id: null, depth: 0, parentToolUseId: null },
      source: null,
    });
  });

  it("maps a tail envelope, kind=line, derives idx from raw and passes through A0 lineage fields", () => {
    const env = {
      v: 1,
      ts: "2026-07-07T00:00:01Z",
      seq: 6,
      session_id: "abc123",
      event: null,
      source: "tail",
      tail_source: "subagents/agent-abc123.jsonl",
      tail_lineno: 4,
      agent_id: "abc123",
      spawn_depth: 1,
      parent_tool_use_id: "toolu_01X",
      raw: { type: "assistant", uuid: "u-1", parentUuid: "u-0", isSidechain: true, slug: "s" },
    };
    const dashEvent = expectNotNull(tracecapToDashEvent(env));
    expect(dashEvent.kind).toBe("line");
    expect(dashEvent.event).toBe("assistant");
    expect(dashEvent.agent).toEqual({ id: "abc123", depth: 1, parentToolUseId: "toolu_01X" });
    expect(dashEvent.idx).toEqual({
      type: "assistant",
      uuid: "u-1",
      parentUuid: "u-0",
      slug: "s",
      isSidechain: true,
    });
    expect(dashEvent.source).toEqual({
      path: "subagents/agent-abc123.jsonl",
      offset: null,
      len: null,
      lineNo: 4,
    });
  });

  it("maps a tracecap marker envelope, kind=marker, root lineage when lineage fields absent", () => {
    const env = {
      v: 1,
      ts: "2026-07-07T00:00:02Z",
      seq: 7,
      session_id: "abc123",
      event: "reconcile",
      source: "tracecap",
      raw: {},
    };
    const dashEvent = expectNotNull(tracecapToDashEvent(env));
    expect(dashEvent.kind).toBe("marker");
    expect(dashEvent.agent).toEqual({ id: null, depth: 0, parentToolUseId: null });
  });

  it("maps Plane 2 eventstream lines (kind=stream), preferring nested event.type over phase", () => {
    const line = JSON.stringify({ phase: "live", event: { type: "message_start", timestamp: "2026-07-07T00:00:03Z" } });
    const dashEvent = tracecapStreamToDashEvent(line, "abc123", 3, "C:\\traces\\abc123\\eventstream.jsonl", "2026-07-07T00:00:04Z");
    expect(dashEvent).not.toBeNull();
    expect(dashEvent?.kind).toBe("stream");
    expect(dashEvent?.event).toBe("message_start");
    expect(dashEvent?.ts).toBe("2026-07-07T00:00:03Z");
    expect(dashEvent?.seq).toBe(3);
    expect(dashEvent?.source).toEqual({
      path: "C:\\traces\\abc123\\eventstream.jsonl",
      offset: null,
      len: null,
      lineNo: 3,
    });
  });

  it("falls back to phase and read-time when the nested event carries neither type nor timestamp", () => {
    const line = JSON.stringify({ phase: "history", raw_text: "hello" });
    const dashEvent = tracecapStreamToDashEvent(line, "abc123", 0, "C:\\traces\\abc123\\eventstream.jsonl", "2026-07-07T00:00:05Z");
    expect(dashEvent?.event).toBe("history");
    expect(dashEvent?.ts).toBe("2026-07-07T00:00:05Z");
  });

  it("returns null for a malformed eventstream line instead of throwing", () => {
    expect(tracecapStreamToDashEvent("not json", "abc123", 0, "path", "ts")).toBeNull();
  });
});
