// Session registry: the shared orchestrator between sse.ts (live + catch-up
// stream) and routes.ts (REST reads). Owns all per-session tailer state.
// Read-only downstream: never opens .offsets.json, never writes to any sink
// file (architecture.md §3 item 5, sse-protocol.md §4).
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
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
import { FileTailer, readEdgeLines } from "./tailer.js";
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
  /** False once history+seqIndex have been released to bound total memory.
   *  Metadata (cwd/startedAt/lastTs/lastSeq/agentKind) survives release, so a
   *  released session still appears correctly in the session list. */
  hydrated: boolean;
  /** Monotonic counter marking the last hydrate, for LRU eviction. */
  hydratedAt: number;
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

/** Last-write time of a session: its events.jsonl (appends do not touch the
 *  directory mtime), else the directory, else 0. Orders the boot index. */
async function sessionMtime(dir: string): Promise<number> {
  for (const p of [path.join(dir, "events.jsonl"), dir]) {
    try {
      return (await stat(p)).mtimeMs;
    } catch {
      // next candidate
    }
  }
  return 0;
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

/** Per-session history was already bounded (MAX_EVENTS, above), but nothing
 *  bounded the NUMBER of sessions holding one: scanExisting() drains every
 *  session dir on disk at boot, so heap scaled with total sink volume rather
 *  than with what any client is viewing. At ~1833 sessions that crossed Node's
 *  ~2GB default old-space cap and the server entered a crash loop
 *  (2026-09-18 incident). Sessions are therefore released after their boot
 *  drain and re-hydrated from disk on demand, with at most MAX_HYDRATED
 *  holding history at once.
 *
 *  The web client already pins every session except the one being viewed at
 *  its current lastSeq (web/src/lib/sessionStream.ts buildScopedSince), so in
 *  normal operation exactly one session hydrates per view. This cap is the
 *  backstop for a client that connects with no `since=` at all. */
export const MAX_HYDRATED = 12;

/** Boot-scan progress, served by /healthz. */
export interface ScanStatus {
  ready: boolean;
  indexed: number;
  total: number;
}

export class SessionRegistry extends EventEmitter {
  private sessions = new Map<string, SessionState>();
  private watchers: FSWatcher[] = [];
  /** Monotonic tick for LRU ordering of hydrated sessions. */
  private hydrateClock = 0;
  /** Set while replaying a session from disk, to suppress re-emission. */
  private silent = false;
  private scan: ScanStatus = { ready: false, indexed: 0, total: 0 };
  private stopped = false;

  constructor(
    private readonly traceDir: string,
    private readonly traceRoot: string,
  ) {
    super();
  }

  scanStatus(): ScanStatus {
    return { ...this.scan };
  }

  /** Indexes every session on disk, then starts the watchers. Asynchronous and
   *  yielding (INC-2026-12-008): the caller listens first, so /healthz answers
   *  while a large sink is still being indexed and the list fills in. */
  async start(): Promise<void> {
    await this.scanExisting("tracecap", this.traceDir);
    await this.scanExisting("legacy", this.traceRoot);
    this.scan.ready = true;
    this.emit("session-list-changed");
    if (this.stopped) return;
    this.watchers.push(
      watchSinkRoot("tracecap", this.traceDir, {
        onSessionAdded: (id) => this.ensureSession("tracecap", this.traceDir, id, true),
        onSessionRemoved: (id) => this.markDeleted("tracecap", id),
        onFileChanged: (id, file) => this.handleFileChanged("tracecap", id, file),
        onReady: () => this.rescanAfterReady("tracecap", this.traceDir),
      }),
    );
    this.watchers.push(
      watchSinkRoot("legacy", this.traceRoot, {
        onSessionAdded: (id) => this.ensureSession("legacy", this.traceRoot, id, true),
        onSessionRemoved: (id) => this.markDeleted("legacy", id),
        onFileChanged: (id, file) => this.handleFileChanged("legacy", id, file),
        onReady: () => this.rescanAfterReady("legacy", this.traceRoot),
      }),
    );
  }

  async stop(): Promise<void> {
    this.stopped = true;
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

  /** Number of sessions currently holding a history window. Diagnostics and
   *  tests only -- the memory ceiling this bounds is the point of the cap. */
  hydratedSessionCount(): number {
    let n = 0;
    for (const s of this.sessions.values()) if (s.hydrated) n++;
    return n;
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
    const state = this.sessions.get(this.key(sink, sessionId));
    if (!state) return undefined;
    this.hydrate(state);
    return state.seqIndex.get(seq);
  }

  /** Drops a session's history window and seq index. Metadata is retained, so
   *  listSessions() is unaffected and the session stays addressable. */
  private release(state: SessionState): void {
    if (!state.hydrated) return;
    state.history = [];
    state.seqIndex = new Map();
    state.hydrated = false;
  }

  /** Fresh tailers at byte 0 of the session's files. */
  private attachTailers(state: SessionState): void {
    if (state.sink === "legacy") {
      state.legacyTailers = {
        events: new FileTailer(path.join(state.dir, "events.jsonl")),
        control: new FileTailer(path.join(state.dir, "control.jsonl")),
      };
    } else {
      state.tracecapTailers = {
        events: new FileTailer(path.join(state.dir, "events.jsonl")),
        stream: new FileTailer(path.join(state.dir, "eventstream.jsonl")),
      };
    }
    state.streamLineNo = 0;
  }

  /** Re-reads a released (or boot-indexed, never-read) session from disk into
   *  its history window. Tailers are rebuilt so the read starts at byte 0, and
   *  the replay is silent -- these events were already emitted
   *  when they were first seen, so re-emitting them would duplicate ids on
   *  every connected SSE stream. */
  private hydrate(state: SessionState): void {
    if (state.hydrated) {
      state.hydratedAt = ++this.hydrateClock;
      return;
    }
    this.attachTailers(state);
    state.hydrated = true;
    state.hydratedAt = ++this.hydrateClock;
    this.silent = true;
    try {
      this.pollSession(state);
    } catch (err) {
      // Unreadable file: stay cold, so the next read retries from byte 0
      // instead of serving a partial window as if it were complete.
      this.release(state);
      throw err;
    } finally {
      this.silent = false;
    }
    this.evictBeyondCap(state);
  }

  /** Keeps at most MAX_HYDRATED sessions holding history, releasing the
   *  least-recently-hydrated first. `keep` is never evicted -- it is the
   *  session the caller is about to read. */
  private evictBeyondCap(keep: SessionState): void {
    const hydrated = [...this.sessions.values()]
      .filter((s) => s.hydrated && s !== keep)
      .sort((a, b) => a.hydratedAt - b.hydratedAt);
    // +1 for `keep`, which is never a candidate.
    let over = hydrated.length + 1 - MAX_HYDRATED;
    for (const s of hydrated) {
      if (over <= 0) break;
      this.release(s);
      over--;
    }
  }

  /** History entries with seq > since, for a client's replay/catch-up cursor. */
  historySince(sink: Sink, sessionId: string, since: number): DashEvent[] {
    const state = this.sessions.get(this.key(sink, sessionId));
    if (!state) return [];
    // A cursor at or past the session's head means the caller is pinning this
    // session, not reading it -- the scoped-stream case for every session the
    // client is NOT viewing. Answer from metadata without paying a hydrate.
    if (since >= state.lastSeq) return [];
    this.hydrate(state);
    return state.history.filter((e) => e.seq > since);
  }

  fullHistory(sink: Sink, sessionId: string): DashEvent[] {
    const state = this.sessions.get(this.key(sink, sessionId));
    if (!state) return [];
    this.hydrate(state);
    return state.history;
  }

  private key(sink: Sink, sessionId: string): string {
    return `${sink}:${sessionId}`;
  }

  /** chokidar `ready` handler: a rejection here would be unhandled. */
  private rescanAfterReady(sink: Sink, root: string): void {
    this.scanExisting(sink, root, true).catch((err: unknown) => {
      console.error(`[tracedeck] rescan after ready failed for ${sink} ${root}:`, err);
    });
  }

  /** Boot index (announce=false) and the post-`ready` rescan (announce=true). The rescan
   *  covers appends/creates that landed between the boot index and chokidar's baseline
   *  stat: warm sessions are polled once, and a cold session is re-indexed so its
   *  history stays empty until a real read hydrates it from byte 0 (no duplicate seqs).
   *  Newest sessions first, one session per event-loop turn (INC-2026-12-008). */
  private async scanExisting(sink: Sink, root: string, announce = false): Promise<void> {
    if (!existsSync(root)) return;
    const names = (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    if (!announce) this.scan.total += names.length;
    const mtimes = new Map(
      await Promise.all(names.map(async (n) => [n, await sessionMtime(path.join(root, n))] as const)),
    );
    names.sort((a, b) => (mtimes.get(b) ?? 0) - (mtimes.get(a) ?? 0));
    for (const name of names) {
      try {
        const state = this.sessions.get(this.key(sink, name));
        if (!state) this.ensureSession(sink, root, name, announce);
        else if (state.hydrated) this.pollSession(state);
        else this.indexMetadata(state);
      } catch (err) {
        // One unreadable session (ENOMEM/EIO over the bind mount) must not end the scan.
        console.error(`[tracedeck] scan failed for ${sink} ${name}:`, err);
      }
      if (!announce && ++this.scan.indexed % 250 === 0) this.emit("session-list-changed");
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  private ensureSession(sink: Sink, root: string, sessionId: string, announce: boolean): void {
    const k = this.key(sink, sessionId);
    if (this.sessions.has(k)) return;
    const state: SessionState = {
      sink,
      sessionId,
      dir: path.join(root, sessionId),
      status: "live",
      lastSeq: 0,
      cwd: null,
      startedAt: null,
      lastTs: null,
      agentKind: null,
      history: [],
      seqIndex: new Map(),
      streamLineNo: 0,
      hydrated: announce,
      hydratedAt: ++this.hydrateClock,
    };
    this.sessions.set(k, state);
    // A session discovered by the boot scan is cold by definition: nothing is
    // watching it yet. Index its list metadata from bounded head/tail windows
    // and hold no history or tailers; a real read hydrates it from byte 0.
    // Draining every file here held boot to total sink volume -- 17.45 GB,
    // >20 min, ENOMEM (INC-2026-12-008; the 2026-09-18 OOM before it).
    if (!announce) {
      this.indexMetadata(state);
      // Clients connected before the scan reached this session replay its
      // backlog now (sse.ts); the boot scan runs after listen.
      this.emit("session-indexed", { sink, sessionId });
      return;
    }
    // Live arrival: a writer is active, so drain what exists (chokidar's
    // ignoreInitial:true means pre-existing bytes raise no watcher event),
    // stream it to clients now, and stay hydrated.
    this.attachTailers(state);
    this.pollSession(state);
    this.emit("session-list-changed");
  }

  /** Session-list metadata (lastSeq, lastTs, startedAt, cwd, agentKind) from the
   *  first and last bytes of each file -- startedAt/cwd/agentKind from the head,
   *  lastSeq/lastTs from the tail, since every sink file is append-only and
   *  seq-ordered. Reads O(window) per file, never the whole file. */
  private indexMetadata(state: SessionState): void {
    const file = (name: string) => path.join(state.dir, name);
    const sources: [string, (text: string) => DashEvent | null, boolean][] =
      state.sink === "legacy"
        ? (["events", "control"] as const).map((kind) => [
            file(`${kind}.jsonl`),
            (text: string) => {
              const env = parseLegacyLine(text, kind);
              return env ? legacyToDashEvent(env) : null;
            },
            false,
          ])
        : [
            [
              file("events.jsonl"),
              (text) => {
                const rec = parseTracecapLine(text);
                return rec ? tracecapToDashEvent(rec) : null;
              },
              false,
            ],
            [
              file("eventstream.jsonl"),
              (text) =>
                tracecapStreamToDashEvent(text, state.sessionId, 0, file("eventstream.jsonl"), new Date().toISOString()),
              true,
            ],
          ];
    for (const [filePath, toDash, isStream] of sources) {
      for (const text of readEdgeLines(filePath, "head")) {
        const e = toDash(text);
        if (!e) continue;
        if (state.startedAt === null) state.startedAt = e.ts;
        if (state.cwd === null && e.cwd) state.cwd = e.cwd;
        if (state.agentKind === null) state.agentKind = agentKindOf(e.raw);
      }
      for (const text of readEdgeLines(filePath, "tail")) {
        const e = toDash(text);
        if (!e) continue;
        if (isStream) {
          state.lastTs = e.ts;
        } else if (e.seq >= state.lastSeq) {
          state.lastSeq = e.seq;
          state.lastTs = e.ts;
        }
      }
    }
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
    // A released session that starts being written again must be re-read from
    // disk first, otherwise its history would hold only the new tail and a
    // viewer would see a truncated session.
    this.hydrate(state);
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

  // Each poll returns one chunk of a tailer's backlog, so a session's catch-up
  // is a loop of bounded batches (the history ring keeps only MAX_EVENTS) rather
  // than every line of a multi-GB file held in one array.
  private pollLegacy(state: SessionState): void {
    const { events, control } = state.legacyTailers as NonNullable<SessionState["legacyTailers"]>;
    for (;;) {
      const ev = events.poll();
      const ct = control.poll();
      const eventEnvs = ev.lines
        .map((l) => parseLegacyLine(l.text, "events"))
        .filter((x): x is LegacyEnvelope => x !== null);
      const controlEnvs = ct.lines
        .map((l) => parseLegacyLine(l.text, "control"))
        .filter((x): x is LegacyEnvelope => x !== null);
      for (const env of mergeLegacyEnvelopes(eventEnvs, controlEnvs)) {
        const dashEvent = legacyToDashEvent(env);
        if (dashEvent) this.recordAndEmit(state, dashEvent);
      }
      if (!ev.more && !ct.more) break;
    }
  }

  private pollTracecap(state: SessionState): void {
    const { events, stream } = state.tracecapTailers as NonNullable<SessionState["tracecapTailers"]>;
    for (;;) {
      const ev = events.poll();
      for (const line of ev.lines) {
        const rec = parseTracecapLine(line.text);
        if (!rec) continue;
        const dashEvent = tracecapToDashEvent(rec);
        if (dashEvent) this.recordAndEmit(state, dashEvent);
      }
      if (!ev.more) break;
    }
    for (;;) {
      const st = stream.poll();
      for (const line of st.lines) {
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
      if (!st.more) break;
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
    if (!this.silent) this.emit("event", dashEvent);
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
