// Session registry: the shared orchestrator between sse.ts (live + catch-up
// stream) and routes.ts (REST reads). Owns all per-session tailer state.
// Read-only downstream: never opens .offsets.json, never writes to any sink
// file (architecture.md §3 item 5, sse-protocol.md §4).
import { EventEmitter } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { FSWatcher } from "chokidar";
import {
  legacyToDashEvent,
  mergeLegacyEnvelopes,
  parseLegacyLine,
  parseTracecapLine,
  tracecapStreamToDashEvent,
  tracecapToDashEvent,
  type LegacyEnvelope,
} from "./adapter.js";
import { FileTailer } from "./tailer.js";
import type { DashEvent, SessionInfo, Sink } from "./types.js";
import { watchSinkRoot } from "./watcher.js";

interface SessionState {
  sink: Sink;
  sessionId: string;
  dir: string;
  status: "live" | "ended";
  lastSeq: number;
  cwd: string | null;
  startedAt: string | null;
  lastTs: string | null;
  agentKind: string | null;
  history: DashEvent[]; // seq-ordered, per session — serves `since=` catch-up
  seqIndex: Map<number, unknown>; // seq -> raw payload, for /raw?seq=
  legacyTailers?: { events: FileTailer; control: FileTailer };
  tracecapTailers?: { events: FileTailer; stream: FileTailer };
  streamLineNo: number;
}

const ROOT_LINEAGE = { id: null, depth: 0, parentToolUseId: null } as const;

/** Best-effort producer discriminator from a raw hook payload's
 *  transcript_path (".../.claude/projects/..." vs ".../.codex/..."). */
function agentKindOf(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const tp = (raw as Record<string, unknown>).transcript_path;
  if (typeof tp !== "string") return null;
  if (tp.includes("/.claude/") || tp.includes("\\.claude\\")) return "claude";
  if (tp.includes("/.codex/") || tp.includes("\\.codex\\")) return "codex";
  return null;
}

/** Bounded ring window per session, mirroring the web client's own
 *  `MAX_EVENTS` cap (web/src/stores/sessionStore.ts) — server-side history was
 *  previously unbounded (perf-findings.md Finding 2: ~450MB RSS holding every
 *  event ever tailed, for every session, forever). Evicted events remain
 *  addressable by seq only if still on disk — /raw?seq= has no disk-fallback
 *  (routes.ts reads seqIndex only), so an evicted seq now returns the existing
 *  404 "seq not seen" path rather than stale/incorrect data. Building a
 *  disk-refetch fallback is out of scope here (same POST-V1 boundary as full
 *  REST-paginated backlog, fix-wave-plan.md). */
export const MAX_EVENTS = 6000;

export class SessionRegistry extends EventEmitter {
  private sessions = new Map<string, SessionState>();
  private watchers: FSWatcher[] = [];

  constructor(
    private readonly traceDir: string,
    private readonly traceRoot: string,
  ) {
    super();
  }

  start(): void {
    this.scanExisting("tracecap", this.traceDir);
    this.scanExisting("legacy", this.traceRoot);
    this.watchers.push(
      watchSinkRoot("tracecap", this.traceDir, {
        onSessionAdded: (id) => this.ensureSession("tracecap", this.traceDir, id, true),
        onSessionRemoved: (id) => this.markDeleted("tracecap", id),
        onFileChanged: (id, file) => this.handleFileChanged("tracecap", id, file),
      }),
    );
    this.watchers.push(
      watchSinkRoot("legacy", this.traceRoot, {
        onSessionAdded: (id) => this.ensureSession("legacy", this.traceRoot, id, true),
        onSessionRemoved: (id) => this.markDeleted("legacy", id),
        onFileChanged: (id, file) => this.handleFileChanged("legacy", id, file),
      }),
    );
  }

  async stop(): Promise<void> {
    await Promise.all(this.watchers.map((w) => w.close()));
  }

  listSessions(): SessionInfo[] {
    return [...this.sessions.values()].map((s) => ({
      sink: s.sink,
      sessionId: s.sessionId,
      status: s.status,
      lastSeq: s.lastSeq,
      cwd: s.cwd,
      startedAt: s.startedAt,
      lastTs: s.lastTs,
      agentKind: s.agentKind,
    }));
  }

  getSessionDir(sink: Sink, sessionId: string): string | undefined {
    return this.sessions.get(this.key(sink, sessionId))?.dir;
  }

  getManifestBody(sink: Sink, sessionId: string): unknown {
    const state = this.sessions.get(this.key(sink, sessionId));
    if (!state) return undefined;
    const manifestPath = path.join(state.dir, "manifest.json");
    if (!existsSync(manifestPath)) return undefined;
    try {
      return JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    } catch {
      return undefined;
    }
  }

  getRawBySeq(sink: Sink, sessionId: string, seq: number): unknown {
    return this.sessions.get(this.key(sink, sessionId))?.seqIndex.get(seq);
  }

  /** History entries with seq > since, for a client's replay/catch-up cursor. */
  historySince(sink: Sink, sessionId: string, since: number): DashEvent[] {
    const state = this.sessions.get(this.key(sink, sessionId));
    if (!state) return [];
    return state.history.filter((e) => e.seq > since);
  }

  fullHistory(sink: Sink, sessionId: string): DashEvent[] {
    return this.sessions.get(this.key(sink, sessionId))?.history ?? [];
  }

  private key(sink: Sink, sessionId: string): string {
    return `${sink}:${sessionId}`;
  }

  private scanExisting(sink: Sink, root: string): void {
    if (!existsSync(root)) return;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory()) this.ensureSession(sink, root, entry.name, false);
    }
  }

  private ensureSession(sink: Sink, root: string, sessionId: string, announce: boolean): void {
    const k = this.key(sink, sessionId);
    if (this.sessions.has(k)) return;
    const dir = path.join(root, sessionId);
    const state: SessionState = {
      sink,
      sessionId,
      dir,
      status: "live",
      lastSeq: 0,
      cwd: null,
      startedAt: null,
      lastTs: null,
      agentKind: null,
      history: [],
      seqIndex: new Map(),
      streamLineNo: 0,
    };
    if (sink === "legacy") {
      state.legacyTailers = {
        events: new FileTailer(path.join(dir, "events.jsonl")),
        control: new FileTailer(path.join(dir, "control.jsonl")),
      };
    } else {
      state.tracecapTailers = {
        events: new FileTailer(path.join(dir, "events.jsonl")),
        stream: new FileTailer(path.join(dir, "eventstream.jsonl")),
      };
    }
    this.sessions.set(k, state);
    // Catch-up: drain whatever already exists on disk before going live —
    // chokidar's ignoreInitial:true means pre-existing files produce no
    // watcher events, so the first poll must happen here explicitly.
    this.pollSession(state);
    if (announce) this.emit("session-list-changed");
  }

  private markDeleted(sink: Sink, sessionId: string): void {
    const state = this.sessions.get(this.key(sink, sessionId));
    if (!state || state.status === "ended") return;
    state.status = "ended";
    const marker: DashEvent = {
      schemaV: 1,
      sink,
      sessionId,
      seq: state.lastSeq + 1,
      ts: new Date().toISOString(),
      kind: "marker",
      event: "session-deleted",
      toolName: null,
      cwd: null,
      permissionMode: null,
      agent: ROOT_LINEAGE,
      idx: null,
      source: null,
      raw: { synthesized: true },
    };
    state.lastSeq = marker.seq;
    this.pushHistory(state, marker);
    this.emit("event", marker);
    this.emit("session-list-changed");
  }

  private handleFileChanged(sink: Sink, sessionId: string, fileName: string): void {
    const state = this.sessions.get(this.key(sink, sessionId));
    if (!state) {
      // A file appeared before its addDir was processed (race) — recover.
      const root = sink === "legacy" ? this.traceRoot : this.traceDir;
      this.ensureSession(sink, root, sessionId, true);
      return;
    }
    if (fileName === "manifest.json") {
      this.emit("manifest", { sink, sessionId, seq: state.lastSeq });
      return;
    }
    this.pollSession(state);
  }

  private pollSession(state: SessionState): void {
    if (state.status === "ended") return;
    if (state.sink === "legacy" && state.legacyTailers) {
      this.pollLegacy(state);
    } else if (state.sink === "tracecap" && state.tracecapTailers) {
      this.pollTracecap(state);
    }
  }

  private pollLegacy(state: SessionState): void {
    const { events, control } = state.legacyTailers as NonNullable<SessionState["legacyTailers"]>;
    const eventLines = events.poll().lines;
    const controlLines = control.poll().lines;
    const eventEnvs = eventLines
      .map((l) => parseLegacyLine(l.text, "events"))
      .filter((x): x is LegacyEnvelope => x !== null);
    const controlEnvs = controlLines
      .map((l) => parseLegacyLine(l.text, "control"))
      .filter((x): x is LegacyEnvelope => x !== null);
    const merged = mergeLegacyEnvelopes(eventEnvs, controlEnvs);
    for (const env of merged) {
      const dashEvent = legacyToDashEvent(env);
      if (dashEvent) this.recordAndEmit(state, dashEvent);
    }
  }

  private pollTracecap(state: SessionState): void {
    const { events, stream } = state.tracecapTailers as NonNullable<SessionState["tracecapTailers"]>;
    for (const line of events.poll().lines) {
      const rec = parseTracecapLine(line.text);
      if (!rec) continue;
      const dashEvent = tracecapToDashEvent(rec);
      if (dashEvent) this.recordAndEmit(state, dashEvent);
    }
    for (const line of stream.poll().lines) {
      const lineNo = state.streamLineNo++;
      const dashEvent = tracecapStreamToDashEvent(
        line.text,
        state.sessionId,
        lineNo,
        path.join(state.dir, "eventstream.jsonl"),
        new Date().toISOString(),
      );
      if (dashEvent) this.recordAndEmit(state, dashEvent, true);
    }
  }

  private recordAndEmit(state: SessionState, dashEvent: DashEvent, isStream = false): void {
    if (!isStream) state.lastSeq = Math.max(state.lastSeq, dashEvent.seq);
    if (state.cwd === null && dashEvent.cwd) state.cwd = dashEvent.cwd;
    if (state.startedAt === null) state.startedAt = dashEvent.ts;
    state.lastTs = dashEvent.ts;
    if (state.agentKind === null) state.agentKind = agentKindOf(dashEvent.raw);
    state.seqIndex.set(dashEvent.seq, dashEvent.raw);
    this.pushHistory(state, dashEvent);
    this.emit("event", dashEvent);
  }

  /** Appends to the session's bounded ring (MAX_EVENTS) and prunes the
   *  seqIndex entry for whatever falls out of the window, so history and
   *  seqIndex stay in lockstep — perf-findings.md Finding 2. */
  private pushHistory(state: SessionState, dashEvent: DashEvent): void {
    state.history.push(dashEvent);
    while (state.history.length > MAX_EVENTS) {
      const evicted = state.history.shift();
      if (evicted !== undefined) state.seqIndex.delete(evicted.seq);
    }
  }
}
