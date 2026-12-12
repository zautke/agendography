// Regression test for perf-findings.md Finding 2 / fix-wave-plan.md P1b:
// SessionState.history + seqIndex used to grow forever (no cap, no eviction),
// ~450MB steady RSS on this host holding 52k lifetime events. Also covers P1a
// (fix-wave-plan.md: cold-connect backlog must be bounded to the same window,
// not fullHistory) — since fullHistory() just returns state.history, bounding
// the underlying array bounds cold-connect replay for free.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_EVENTS, MAX_HYDRATED, SessionRegistry } from "../src/sessions.js";
import { FileTailer } from "../src/tailer.js";

const SESSION_ID = "bounded-history-session";

function tracecapLine(seq: number): string {
  return JSON.stringify({
    v: 1,
    ts: new Date(2026, 6, 7, 0, 0, seq).toISOString(),
    seq,
    session_id: SESSION_ID,
    event: "PreToolUse",
    cwd: "C:\\work",
    permission_mode: "default",
    tool_name: "Read",
    source: "hook",
    raw: { tool_name: "Read", seq },
  });
}

describe("SessionRegistry — bounded per-session history (P1b/P1a regression)", () => {
  let root: string;
  let traceDir: string;
  let registry: SessionRegistry;

  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), "tracedeck-sessions-"));
    traceDir = path.join(root, "tracecap");
    const sessionDir = path.join(traceDir, SESSION_ID);
    // Real directory tree; ensureSession/pollSession run synchronously during
    // start()'s scanExisting, so no chokidar timing to race in this test.
    const total = MAX_EVENTS + 500;
    const lines = Array.from({ length: total }, (_, i) => tracecapLine(i + 1)).join("\n") + "\n";
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(path.join(sessionDir, "events.jsonl"), lines, "utf8");

    // legacy root deliberately absent — scanExisting("legacy", root) returns
    // early via existsSync, no legacy fixture needed for this test.
    registry = new SessionRegistry(traceDir, path.join(root, "legacy-does-not-exist"));
    await registry.start();
  });

  afterEach(async () => {
    await registry.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("never lets a session's history exceed MAX_EVENTS", async () => {
    const history = await registry.fullHistory("tracecap", SESSION_ID);
    expect(history.length).toBe(MAX_EVENTS);
  });

  it("keeps the most recent MAX_EVENTS entries, evicting the oldest first (ring, not truncation from the end)", async () => {
    const history = await registry.fullHistory("tracecap", SESSION_ID);
    const seqs = history.map((e) => e.seq);
    const total = MAX_EVENTS + 500;
    expect(seqs[0]).toBe(total - MAX_EVENTS + 1);
    expect(seqs[seqs.length - 1]).toBe(total);
  });

  it("reports the true lastSeq in session-list metadata even though history is bounded", () => {
    const info = registry.listSessions().find((s) => s.sessionId === SESSION_ID);
    expect(info?.lastSeq).toBe(MAX_EVENTS + 500);
  });

  it("prunes seqIndex in lockstep: an evicted seq is no longer fetchable via /raw?seq= (getRawBySeq)", async () => {
    expect(await registry.getRawBySeq("tracecap", SESSION_ID, 1)).toBeUndefined();
  });

  it("still serves /raw?seq= for a seq inside the retained window", async () => {
    const total = MAX_EVENTS + 500;
    expect(await registry.getRawBySeq("tracecap", SESSION_ID, total)).toBeDefined();
  });
});

// Regression test for the 2026-09-18 OOM incident: per-session history was
// bounded (above) but the NUMBER of sessions holding one was not, so
// scanExisting() drained every session on disk into memory at boot and heap
// scaled with total sink volume. Sessions are now released after their boot
// drain and re-hydrated from disk on read, capped at MAX_HYDRATED.
describe("SessionRegistry — lazy hydration (2026-09-18 OOM regression)", () => {
  const SESSIONS = Array.from({ length: MAX_HYDRATED + 8 }, (_, i) => `cold-session-${i}`);
  const EVENTS_PER_SESSION = 5;
  let root: string;
  let traceDir: string;
  let registry: SessionRegistry;

  function lineFor(sessionId: string, seq: number): string {
    return JSON.stringify({
      v: 1,
      ts: new Date(2026, 8, 18, 0, 0, seq).toISOString(),
      seq,
      session_id: sessionId,
      event: "PreToolUse",
      cwd: "C:\\work",
      permission_mode: "default",
      tool_name: "Read",
      source: "hook",
      raw: { tool_name: "Read", seq },
    });
  }

  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), "tracedeck-hydrate-"));
    traceDir = path.join(root, "tracecap");
    for (const id of SESSIONS) {
      const dir = path.join(traceDir, id);
      mkdirSync(dir, { recursive: true });
      const lines =
        Array.from({ length: EVENTS_PER_SESSION }, (_, i) => lineFor(id, i + 1)).join("\n") + "\n";
      writeFileSync(path.join(dir, "events.jsonl"), lines, "utf8");
    }
    registry = new SessionRegistry(traceDir, path.join(root, "legacy-does-not-exist"));
    await registry.start();
  });

  afterEach(async () => {
    await registry.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("holds no session history after the boot scan — this is the OOM fix", () => {
    expect(registry.hydratedSessionCount()).toBe(0);
  });

  it("still lists every session with correct metadata while holding no history", () => {
    const list = registry.listSessions();
    expect(list.length).toBe(SESSIONS.length);
    for (const info of list) {
      expect(info.lastSeq).toBe(EVENTS_PER_SESSION);
      expect(info.cwd).toBe("C:\\work");
      expect(info.startedAt).not.toBeNull();
    }
  });

  it("re-reads a released session from disk in full when it is actually read", async () => {
    const history = await registry.fullHistory("tracecap", SESSIONS[0] as string);
    expect(history.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it("serves /raw?seq= from a released session by hydrating on demand", async () => {
    expect(await registry.getRawBySeq("tracecap", SESSIONS[1] as string, 3)).toBeDefined();
  });

  it("does not hydrate a session whose cursor is already at its head (the scoped-stream pin)", async () => {
    const before = registry.hydratedSessionCount();
    const backlog = await registry.historySince("tracecap", SESSIONS[2] as string, EVENTS_PER_SESSION);
    expect(backlog).toEqual([]);
    expect(registry.hydratedSessionCount()).toBe(before);
  });

  it("hydrates when the cursor is behind the head, returning only newer events", async () => {
    const backlog = await registry.historySince("tracecap", SESSIONS[3] as string, 3);
    expect(backlog.map((e) => e.seq)).toEqual([4, 5]);
  });

  it("returns every session's window when more than MAX_HYDRATED are read at once (Codex P2, PR #8)", async () => {
    const results = await Promise.all(SESSIONS.map((id) => registry.fullHistory("tracecap", id)));
    for (const history of results) expect(history.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it("never holds more than MAX_HYDRATED sessions, evicting least-recently-read first", async () => {
    for (const id of SESSIONS) await registry.fullHistory("tracecap", id);
    expect(registry.hydratedSessionCount()).toBeLessThanOrEqual(MAX_HYDRATED);
    // The most recently read session survived eviction.
    const last = SESSIONS[SESSIONS.length - 1] as string;
    expect((await registry.fullHistory("tracecap", last)).length).toBe(EVENTS_PER_SESSION);
  });

  it("emits nothing while replaying from disk — a re-read must not duplicate live events", async () => {
    const seen: unknown[] = [];
    registry.on("event", (e) => seen.push(e));
    await registry.fullHistory("tracecap", SESSIONS[4] as string);
    expect(seen).toEqual([]);
  });

  it("is idempotent: reading the same session twice yields identical history", async () => {
    const id = SESSIONS[5] as string;
    const first = (await registry.fullHistory("tracecap", id)).map((e) => e.seq);
    const second = (await registry.fullHistory("tracecap", id)).map((e) => e.seq);
    expect(second).toEqual(first);
  });
});

// INC-2026-12-008: the boot scan drained every session file through the tailer
// synchronously before the HTTP server listened -- 17.45 GB over a Docker
// Desktop bind mount took >20 min (or died with ENOMEM in readSync) and the
// app never opened its port. Boot now indexes each cold session from bounded
// head/tail windows, newest first, yielding to the event loop between sessions.
describe("SessionRegistry — bounded async boot scan (INC-2026-12-008)", () => {
  const BIG = "big-session";
  const FILLER = 1500;
  const PAD = "p".repeat(4096);
  let root: string;
  let traceDir: string;
  let registry: SessionRegistry;

  function line(sessionId: string, seq: number, extra: Record<string, unknown> = {}): string {
    return JSON.stringify({
      v: 1,
      ts: new Date(Date.UTC(2026, 11, 8, 0, 0, 0, seq)).toISOString(),
      seq,
      session_id: sessionId,
      event: "PreToolUse",
      cwd: seq === 1 ? "C:\\work" : null,
      permission_mode: "default",
      tool_name: "Read",
      source: "hook",
      raw: { transcript_path: "/home/u/.claude/projects/x.jsonl", seq, ...extra },
    });
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "tracedeck-boot-"));
    traceDir = path.join(root, "tracecap");
    const bigDir = path.join(traceDir, BIG);
    mkdirSync(bigDir, { recursive: true });
    const lines = [line(BIG, 1)];
    for (let s = 2; s <= FILLER; s++) lines.push(line(BIG, s, { pad: PAD }));
    // Last line larger than any sane tail window: the index must widen to find it.
    lines.push(line(BIG, FILLER + 1, { pad: "q".repeat(2 * 1024 * 1024) }));
    writeFileSync(path.join(bigDir, "events.jsonl"), lines.join("\n") + "\n", "utf8");

    for (const [id, year] of [["a-old-session", 2020], ["z-new-session", 2025]] as const) {
      const dir = path.join(traceDir, id);
      mkdirSync(dir, { recursive: true });
      const f = path.join(dir, "events.jsonl");
      writeFileSync(f, [1, 2, 3].map((s) => line(id, s)).join("\n") + "\n", "utf8");
      const t = new Date(Date.UTC(year, 0, 1));
      utimesSync(f, t, t);
      utimesSync(dir, t, t);
    }
    registry = new SessionRegistry(traceDir, path.join(root, "legacy-does-not-exist"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await registry.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("returns control to the event loop during the scan and reports readiness", async () => {
    let yielded = false;
    const started = registry.start();
    setImmediate(() => {
      yielded = true;
    });
    expect(registry.scanStatus().ready).toBe(false);
    await started;
    expect(yielded).toBe(true);
    expect(registry.scanStatus()).toEqual({ ready: true, indexed: 3, total: 3 });
  });

  it("indexes cold sessions without draining their files through the tailer", async () => {
    const poll = vi.spyOn(FileTailer.prototype, "poll");
    await registry.start();
    expect(poll).not.toHaveBeenCalled();
    const info = registry.listSessions().find((s) => s.sessionId === BIG);
    expect(info).toMatchObject({
      lastSeq: FILLER + 1,
      cwd: "C:\\work",
      startedAt: new Date(Date.UTC(2026, 11, 8, 0, 0, 0, 1)).toISOString(),
      lastTs: new Date(Date.UTC(2026, 11, 8, 0, 0, 0, FILLER + 1)).toISOString(),
      agentKind: "claude",
      status: "live",
    });
    expect(registry.hydratedSessionCount()).toBe(0);
  });

  it("still hydrates a boot-indexed session in full on demand", async () => {
    await registry.start();
    const seqs = (await registry.fullHistory("tracecap", BIG)).map((e) => e.seq);
    expect(seqs.length).toBe(FILLER + 1);
    expect(seqs[seqs.length - 1]).toBe(FILLER + 1);
  });

  it("indexes the newest sessions first", async () => {
    await registry.start();
    const order = registry.listSessions().map((s) => s.sessionId);
    expect(order).toEqual([BIG, "z-new-session", "a-old-session"]);
  });
});
// Tolerance sweep 2026-12-11: hydrate drained a session's whole file in one
// synchronous call (~40 ms per MB), freezing every client and /healthz -- 140 s
// for a 3.55 GB session. It now reads only the last MAX_EVENTS lines and yields
// between slices; and replay suppression is per session, so one session's load
// cannot swallow another session's live events.
describe("SessionRegistry — non-blocking hydrate (tolerance sweep 2026-12-11)", () => {
  let root: string;
  let traceDir: string;
  let registry: SessionRegistry;
  const PAD = "p".repeat(2048);

  function line(sessionId: string, seq: number): string {
    return JSON.stringify({ v: 1, ts: new Date(Date.UTC(2026, 11, 11, 0, 0, 0, seq)).toISOString(), seq, session_id: sessionId, event: "PreToolUse", source: "hook", raw: { seq, pad: PAD } });
  }

  function streamLine(n: number): string {
    return JSON.stringify({ phase: "delta", event: { type: "delta", timestamp: new Date(Date.UTC(2026, 11, 12, 0, 0, n)).toISOString() } }) + "\n";
  }

  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), "tracedeck-nonblock-"));
    traceDir = path.join(root, "tracecap");
    for (const [id, n] of [["big", MAX_EVENTS * 2], ["live", 3]] as const) {
      mkdirSync(path.join(traceDir, id), { recursive: true });
      writeFileSync(path.join(traceDir, id, "events.jsonl"), Array.from({ length: n }, (_, i) => line(id, i + 1)).join("\n") + "\n");
    }
    writeFileSync(path.join(traceDir, "live", "eventstream.jsonl"), streamLine(0));
    registry = new SessionRegistry(traceDir, path.join(root, "legacy-absent"));
    await registry.start();
  });

  afterEach(async () => {
    await registry.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("returns the same window a full drain would, without reading the whole file", async () => {
    const poll = vi.spyOn(FileTailer.prototype, "poll");
    const seqs = (await registry.fullHistory("tracecap", "big")).map((e) => e.seq);
    expect(seqs.length).toBe(MAX_EVENTS);
    expect(seqs[0]).toBe(MAX_EVENTS + 1);
    expect(seqs[seqs.length - 1]).toBe(MAX_EVENTS * 2);
    // The tailer starts at the window's end: its polls find nothing left to read.
    expect(poll.mock.results.every((r) => (r.value as { lines: unknown[] }).lines.length === 0)).toBe(true);
    vi.restoreAllMocks();
  });

  it("lets the event loop run while it loads (~12 MB here)", async () => {
    let turns = 0;
    const tick = setInterval(() => turns++, 0);
    await registry.fullHistory("tracecap", "big");
    clearInterval(tick);
    expect(turns).toBeGreaterThan(3);
  });

  it("shares one load between concurrent readers", async () => {
    const [a, b] = await Promise.all([registry.fullHistory("tracecap", "big"), registry.historySince("tracecap", "big", 0)]);
    expect(a.map((e) => e.seq)).toEqual(b.map((e) => e.seq));
  });

  it("survives an unreadable file on a live poll (EACCES while the host writer holds it)", async () => {
    await registry.fullHistory("tracecap", "live");
    const unhandled: unknown[] = [];
    const onUnhandled = (r: unknown): void => void unhandled.push(r);
    process.on("unhandledRejection", onUnhandled);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(FileTailer.prototype, "poll").mockImplementation(() => {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    });
    try {
      (registry as unknown as { handleFileChanged: (s: string, id: string, f: string) => void }).handleFileChanged("tracecap", "live", "events.jsonl");
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
      expect(logged).toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", onUnhandled);
      vi.restoreAllMocks();
    }
  });

  it("still emits another session's live events while one session loads", async () => {
    await registry.fullHistory("tracecap", "live");
    const seen: number[] = [];
    registry.on("event", (e: { sessionId: string; seq: number }) => {
      if (e.sessionId === "live") seen.push(e.seq);
    });
    const loading = registry.fullHistory("tracecap", "big");
    appendFileSync(path.join(traceDir, "live", "events.jsonl"), line("live", 4) + "\n");
    (registry as unknown as { handleFileChanged: (s: string, id: string, f: string) => void }).handleFileChanged("tracecap", "live", "events.jsonl");
    await loading;
    await new Promise((r) => setImmediate(r));
    expect(seen).toEqual([4]);
  });

  it("emits an append that lands while a read loads the session, not the history it re-reads (Codex P2, PR #8)", async () => {
    const seen: number[] = [];
    registry.on("event", (e: { sessionId: string; seq: number }) => {
      if (e.sessionId === "big") seen.push(e.seq);
    });
    const loading = registry.fullHistory("tracecap", "big");
    await new Promise((r) => setImmediate(r));
    appendFileSync(path.join(traceDir, "big", "events.jsonl"), line("big", MAX_EVENTS * 2 + 1) + "\n");
    await loading;
    expect(seen).toEqual([MAX_EVENTS * 2 + 1]);
  });

  it("emits stream lines appended since the session was announced, and only those", async () => {
    const streamPath = path.join(traceDir, "live", "eventstream.jsonl");
    const s = streamLine;
    const seen: string[] = [];
    registry.on("event", (e: { sessionId: string; kind: string; seq: number }) => {
      if (e.sessionId === "live") seen.push(`${e.kind}:${e.seq}`);
    });
    appendFileSync(streamPath, s(1) + s(2)); // after the boot index: new; line 0 was indexed
    await registry.fullHistory("tracecap", "live");
    expect(seen).toEqual(["stream:1", "stream:2"]);
    // Released, then re-read with one more line: only that line is new.
    const internals = registry as unknown as { sessions: Map<string, unknown>; release: (s: unknown) => void };
    internals.release(internals.sessions.get("tracecap:live"));
    appendFileSync(streamPath, s(3));
    await registry.fullHistory("tracecap", "live");
    expect(seen).toEqual(["stream:1", "stream:2", "stream:3"]);
  });
});
