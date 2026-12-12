// Regression test for correctness-findings.md Finding 1 / fix-wave-plan.md C1:
// a live event landing on a not-yet-reached session, while another session's
// backlog is still being replayed, used to be flushed twice (once inline by
// the backlog read seeing the live-mutated history, once by the separate
// live-buffer flush) under the same SSE `id:`.
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { MAX_CLIENT_LAG_BYTES, registerSseRoute } from "../src/sse.js";
import { SessionRegistry as RealSessionRegistry, type SessionRegistry } from "../src/sessions.js";
import type { DashEvent, SessionInfo, Sink } from "../src/types.js";

function makeDashEvent(sink: Sink, sessionId: string, seq: number): DashEvent {
  return {
    schemaV: 1,
    sink,
    sessionId,
    seq,
    ts: new Date().toISOString(),
    kind: "hook",
    event: "PreToolUse",
    toolName: "Read",
    cwd: null,
    permissionMode: null,
    agent: { id: null, depth: 0, parentToolUseId: null },
    idx: null,
    source: null,
    raw: {},
  };
}

/** Minimal fake standing in for SessionRegistry: same public shape sse.ts
 *  actually calls (listSessions/historySince/fullHistory/on/off, inherited
 *  from EventEmitter). `fullHistory("tracecap", "A", ...)` — the FIRST session
 *  the backlog loop reaches — synchronously injects a live event onto session
 *  B (mutates B's own history array and emits "event"), exactly mirroring what
 *  the real registry's `recordAndEmit` does when a live write lands mid-loop.
 *  This is the precondition the real bug required: an event landing for a
 *  not-yet-reached session, after the live listener is attached but before
 *  that session's own backlog is read. */
class FakeRegistry extends EventEmitter {
  private readonly historyByKey = new Map<string, DashEvent[]>();
  private injected = false;

  constructor(private readonly sessions: SessionInfo[]) {
    super();
    for (const s of sessions) this.historyByKey.set(`${s.sink}:${s.sessionId}`, []);
  }

  seedHistory(sink: Sink, sessionId: string, events: DashEvent[]): void {
    this.historyByKey.set(`${sink}:${sessionId}`, events);
  }

  listSessions(): SessionInfo[] {
    return this.sessions;
  }

  historySince(sink: Sink, sessionId: string, since: number): DashEvent[] {
    return this.fullHistory(sink, sessionId).filter((e) => e.seq > since);
  }

  fullHistory(sink: Sink, sessionId: string): DashEvent[] {
    if (sink === "tracecap" && sessionId === "A" && !this.injected) {
      this.injected = true;
      const liveEventForB = makeDashEvent("tracecap", "B", 1);
      this.historyByKey.get("tracecap:B")?.push(liveEventForB);
      this.emit("event", liveEventForB);
    }
    return this.historyByKey.get(`${sink}:${sessionId}`) ?? [];
  }
}

/** Reads SSE bytes off the response body until no new chunk arrives within
 *  `quietMs`, then cancels the underlying stream (triggers Hono's `onAbort`,
 *  letting the route handler's cleanup run) and returns every `id:` line seen. */
async function collectSseIds(res: Response, quietMs = 250): Promise<string[]> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error("no response body reader");
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const timeout = new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), quietMs));
    const outcome: { done: boolean; value?: Uint8Array } | "timeout" = await Promise.race([
      reader.read() as Promise<{ done: boolean; value?: Uint8Array }>,
      timeout,
    ]);
    if (outcome === "timeout") break;
    const { done, value } = outcome;
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return [...buffer.matchAll(/^id: (.+)$/gm)].map((m) => m[1] as string);
}

describe("SSE catch-up (C1 regression — correctness-findings.md Finding 1)", () => {
  it("delivers each event exactly once even when a live event lands on a not-yet-reached session during another session's backlog replay", async () => {
    const sessions: SessionInfo[] = [
      { sink: "tracecap", sessionId: "A", status: "live", lastSeq: 500, cwd: null, startedAt: null },
      { sink: "tracecap", sessionId: "B", status: "live", lastSeq: 0, cwd: null, startedAt: null },
    ];
    const registry = new FakeRegistry(sessions);
    // A large backlog for session A — the real host's e2e-smoke.md recorded an
    // 11-session, multi-second replay; 500 events is enough to make the
    // A-then-B iteration order (and the injection timing) deterministic here.
    registry.seedHistory(
      "tracecap",
      "A",
      Array.from({ length: 500 }, (_, i) => makeDashEvent("tracecap", "A", i + 1)),
    );

    const app = new Hono();
    registerSseRoute(app, registry as unknown as SessionRegistry);

    const res = await app.request("/api/stream");
    const ids = await collectSseIds(res);

    const bEventIds = ids.filter((id) => id === "tracecap:B:1");
    expect(bEventIds.length).toBe(1);

    // Every id delivered on this connection must be unique — the general form
    // of the C1 invariant, not just the specific B:1 case above.
    const counts = new Map<string, number>();
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
    const duplicates = [...counts.entries()].filter(([, n]) => n > 1);
    expect(duplicates).toEqual([]);

    // Sanity: A's full 500-event backlog and B's single live event were both
    // actually delivered (not accidentally dropped by the dedup fix).
    expect(ids.filter((id) => id.startsWith("tracecap:A:")).length).toBe(500);
  });

  it("session= scopes backlog and live events to one session", async () => {
    const sessions: SessionInfo[] = [
      { sink: "tracecap", sessionId: "A", status: "live", lastSeq: 0, cwd: null, startedAt: null },
      { sink: "tracecap", sessionId: "B", status: "live", lastSeq: 0, cwd: null, startedAt: null },
    ];
    const registry = new FakeRegistry(sessions);
    registry.seedHistory("tracecap", "A", [makeDashEvent("tracecap", "A", 1), makeDashEvent("tracecap", "A", 2)]);
    registry.seedHistory("tracecap", "B", [makeDashEvent("tracecap", "B", 1)]);

    const app = new Hono();
    registerSseRoute(app, registry as unknown as SessionRegistry);

    const res = await app.request("/api/stream?session=tracecap:A");
    // Manifest frames arrive after the backlog, via the live handler.
    setTimeout(() => {
      registry.emit("manifest", { sink: "tracecap", sessionId: "A", seq: 9 });
      registry.emit("manifest", { sink: "tracecap", sessionId: "B", seq: 9 });
    }, 50);
    const ids = await collectSseIds(res);
    expect(ids).toContain("tracecap:A:9");
    expect(ids).not.toContain("tracecap:B:9");
    // B's backlog and B's live event (injected by FakeRegistry mid-replay) are both filtered.
    expect(ids.filter((id) => id.startsWith("tracecap:B:"))).toEqual([]);
    expect(ids.filter((id) => id.startsWith("tracecap:A:"))).toEqual(["tracecap:A:1", "tracecap:A:2", "tracecap:A:9"]);
  });
});

// Codex P2 on PR #4 (INC-2026-12-008 follow-up): the boot scan now runs after
// listen, so a client can connect before its session is indexed. The backlog
// loop reads listSessions() once at connect time and the web client never
// reconnects, so that session stayed blank until a reload.
describe("SSE during the background boot scan", () => {
  it("replays a session's backlog to a client that connected before the scan indexed it", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "tracedeck-sse-boot-"));
    const dir = path.join(root, "tracecap", "S");
    mkdirSync(dir, { recursive: true });
    const line = (seq: number): string =>
      JSON.stringify({ v: 1, ts: new Date(Date.UTC(2026, 11, 8, 0, 0, seq)).toISOString(), seq, session_id: "S", event: "PreToolUse", source: "hook", raw: {} });
    writeFileSync(path.join(dir, "events.jsonl"), [1, 2, 3].map(line).join("\n") + "\n");
    const registry = new RealSessionRegistry(path.join(root, "tracecap"), path.join(root, "legacy-absent"));
    try {
      const app = new Hono();
      registerSseRoute(app, registry);
      const res = await app.request("/api/stream?session=tracecap:S");
      setTimeout(() => void registry.start(), 50);
      const ids = await collectSseIds(res, 500);
      expect(ids).toEqual(["tracecap:S:1", "tracecap:S:2", "tracecap:S:3"]);
    } finally {
      await registry.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
// Tolerance sweep 2026-12-11: live writes were fire-and-forget, so a client
// that stopped reading grew the heap without bound (one stalled client on a
// 50 lines/s session: +210 MiB in 120 s). Frames are now serialized and a
// client more than MAX_CLIENT_LAG_BYTES behind is dropped; EventSource then
// reconnects with Last-Event-ID and resumes from there.
describe("SSE back pressure", () => {
  const sessions: SessionInfo[] = [{ sink: "tracecap", sessionId: "A", status: "live", lastSeq: 5, cwd: null, startedAt: null }];

  it("disconnects a client that stops reading once it is MAX_CLIENT_LAG_BYTES behind, and cleans up", async () => {
    const registry = new FakeRegistry(sessions);
    const app = new Hono();
    registerSseRoute(app, registry as unknown as SessionRegistry);
    const res = await app.request("/api/stream?session=tracecap:A");
    await new Promise((r) => setTimeout(r, 50)); // backlog (empty) done, live mode
    expect(registry.listenerCount("event")).toBe(1);
    const big = "x".repeat(1024 * 1024);
    // The body is never read: frames pile up behind the first write.
    for (let seq = 1; seq <= Math.ceil(MAX_CLIENT_LAG_BYTES / big.length) + 2; seq++) {
      registry.emit("event", { ...makeDashEvent("tracecap", "A", seq), raw: { big } });
    }
    await new Promise((r) => setTimeout(r, 50));
    expect(registry.listenerCount("event")).toBe(0);
    await res.body?.cancel();
  });

  it("delivers one valid frame larger than the lag cap to a reading client (Codex P2, PR #8)", async () => {
    const registry = new FakeRegistry(sessions);
    const huge = "z".repeat(MAX_CLIENT_LAG_BYTES + 1024 * 1024);
    registry.seedHistory("tracecap", "A", [{ ...makeDashEvent("tracecap", "A", 1), raw: { huge } }, makeDashEvent("tracecap", "A", 2)]);
    const app = new Hono();
    registerSseRoute(app, registry as unknown as SessionRegistry);
    const ids = await collectSseIds(await app.request("/api/stream?session=tracecap:A"), 500);
    expect(ids).toEqual(["tracecap:A:1", "tracecap:A:2"]);
  });

  it("keeps a client that reads, however much it is sent", async () => {
    const registry = new FakeRegistry(sessions);
    const app = new Hono();
    registerSseRoute(app, registry as unknown as SessionRegistry);
    const res = await app.request("/api/stream?session=tracecap:A");
    await new Promise((r) => setTimeout(r, 50));
    const big = "x".repeat(1024 * 1024);
    const reading = collectSseIds(res, 500);
    for (let seq = 1; seq <= 20; seq++) {
      registry.emit("event", { ...makeDashEvent("tracecap", "A", seq), raw: { big } });
      await new Promise((r) => setTimeout(r, 5));
    }
    const ids = await reading;
    expect(ids.length).toBe(20);
  });

  it("lets the event loop run while it replays a large backlog to a fast reader", async () => {
    const registry = new FakeRegistry(sessions);
    const pad = "y".repeat(100 * 1024);
    registry.seedHistory("tracecap", "A", Array.from({ length: 200 }, (_, i) => ({ ...makeDashEvent("tracecap", "A", i + 1), raw: { pad } })));
    const app = new Hono();
    registerSseRoute(app, registry as unknown as SessionRegistry);
    const res = await app.request("/api/stream?session=tracecap:A");
    let turns = 0;
    const tick = setInterval(() => turns++, 0);
    // Count turns only until the last backlog frame arrives.
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("id: tracecap:A:200\n")) {
      const { done, value } = (await reader.read()) as { done: boolean; value?: Uint8Array };
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    clearInterval(tick);
    await reader.cancel();
    expect(text).toContain("id: tracecap:A:200\n");
    // ~20 MB at one yield per MB: the loop must turn during the replay, not only after it.
    expect(turns).toBeGreaterThan(5);
  });

  it("resumes from Last-Event-ID on reconnect", async () => {
    const registry = new FakeRegistry(sessions);
    registry.seedHistory("tracecap", "A", [1, 2, 3, 4, 5].map((s) => makeDashEvent("tracecap", "A", s)));
    const app = new Hono();
    registerSseRoute(app, registry as unknown as SessionRegistry);
    const res = await app.request("/api/stream?session=tracecap:A", { headers: { "Last-Event-ID": "tracecap:A:3" } });
    expect(await collectSseIds(res)).toEqual(["tracecap:A:4", "tracecap:A:5"]);
  });

  it("keeps stream-line ids in their own namespace, for dedup and resume (Codex P2, PR #8)", async () => {
    const registry = new FakeRegistry(sessions);
    const stream = (line: number): DashEvent => ({ ...makeDashEvent("tracecap", "A", line), kind: "stream" });
    // Event 1 and stream line 1 are different frames; stream line 9 is not event 9.
    registry.seedHistory("tracecap", "A", [makeDashEvent("tracecap", "A", 1), stream(1), stream(9), stream(10), makeDashEvent("tracecap", "A", 2)]);
    const app = new Hono();
    registerSseRoute(app, registry as unknown as SessionRegistry);
    expect(await collectSseIds(await app.request("/api/stream?session=tracecap:A"))).toEqual([
      "tracecap:A:1",
      "tracecap:A:stream:1",
      "tracecap:A:stream:9",
      "tracecap:A:stream:10",
      "tracecap:A:2",
    ]);
    const res = await app.request("/api/stream?session=tracecap:A", { headers: { "Last-Event-ID": "tracecap:A:stream:9" } });
    expect(await collectSseIds(res)).toEqual(["tracecap:A:stream:10", "tracecap:A:2"]);
  });
});