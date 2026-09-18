// Regression test for perf-findings.md Finding 2 / fix-wave-plan.md P1b:
// SessionState.history + seqIndex used to grow forever (no cap, no eviction),
// ~450MB steady RSS on this host holding 52k lifetime events. Also covers P1a
// (fix-wave-plan.md: cold-connect backlog must be bounded to the same window,
// not fullHistory) — since fullHistory() just returns state.history, bounding
// the underlying array bounds cold-connect replay for free.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_EVENTS, MAX_HYDRATED, SessionRegistry } from "../src/sessions.js";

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

  beforeEach(() => {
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
    registry.start();
  });

  afterEach(async () => {
    await registry.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("never lets a session's history exceed MAX_EVENTS", () => {
    const history = registry.fullHistory("tracecap", SESSION_ID);
    expect(history.length).toBe(MAX_EVENTS);
  });

  it("keeps the most recent MAX_EVENTS entries, evicting the oldest first (ring, not truncation from the end)", () => {
    const history = registry.fullHistory("tracecap", SESSION_ID);
    const seqs = history.map((e) => e.seq);
    const total = MAX_EVENTS + 500;
    expect(seqs[0]).toBe(total - MAX_EVENTS + 1);
    expect(seqs[seqs.length - 1]).toBe(total);
  });

  it("reports the true lastSeq in session-list metadata even though history is bounded", () => {
    const info = registry.listSessions().find((s) => s.sessionId === SESSION_ID);
    expect(info?.lastSeq).toBe(MAX_EVENTS + 500);
  });

  it("prunes seqIndex in lockstep: an evicted seq is no longer fetchable via /raw?seq= (getRawBySeq)", () => {
    expect(registry.getRawBySeq("tracecap", SESSION_ID, 1)).toBeUndefined();
  });

  it("still serves /raw?seq= for a seq inside the retained window", () => {
    const total = MAX_EVENTS + 500;
    expect(registry.getRawBySeq("tracecap", SESSION_ID, total)).toBeDefined();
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

  beforeEach(() => {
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
    registry.start();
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

  it("re-reads a released session from disk in full when it is actually read", () => {
    const history = registry.fullHistory("tracecap", SESSIONS[0] as string);
    expect(history.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it("serves /raw?seq= from a released session by hydrating on demand", () => {
    expect(registry.getRawBySeq("tracecap", SESSIONS[1] as string, 3)).toBeDefined();
  });

  it("does not hydrate a session whose cursor is already at its head (the scoped-stream pin)", () => {
    const before = registry.hydratedSessionCount();
    const backlog = registry.historySince("tracecap", SESSIONS[2] as string, EVENTS_PER_SESSION);
    expect(backlog).toEqual([]);
    expect(registry.hydratedSessionCount()).toBe(before);
  });

  it("hydrates when the cursor is behind the head, returning only newer events", () => {
    const backlog = registry.historySince("tracecap", SESSIONS[3] as string, 3);
    expect(backlog.map((e) => e.seq)).toEqual([4, 5]);
  });

  it("never holds more than MAX_HYDRATED sessions, evicting least-recently-read first", () => {
    for (const id of SESSIONS) registry.fullHistory("tracecap", id);
    expect(registry.hydratedSessionCount()).toBeLessThanOrEqual(MAX_HYDRATED);
    // The most recently read session survived eviction.
    const last = SESSIONS[SESSIONS.length - 1] as string;
    expect(registry.fullHistory("tracecap", last).length).toBe(EVENTS_PER_SESSION);
  });

  it("emits nothing while replaying from disk — a re-read must not duplicate live events", () => {
    const seen: unknown[] = [];
    registry.on("event", (e) => seen.push(e));
    registry.fullHistory("tracecap", SESSIONS[4] as string);
    expect(seen).toEqual([]);
  });

  it("is idempotent: reading the same session twice yields identical history", () => {
    const id = SESSIONS[5] as string;
    const first = registry.fullHistory("tracecap", id).map((e) => e.seq);
    const second = registry.fullHistory("tracecap", id).map((e) => e.seq);
    expect(second).toEqual(first);
  });
});
