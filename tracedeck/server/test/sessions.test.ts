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
import { MAX_EVENTS, SessionRegistry } from "../src/sessions.js";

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
