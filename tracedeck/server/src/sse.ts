// ONE multiplexed SSE endpoint: GET /api/stream?since=<sink:sessionId:seq,...>
// per docs/blackboard/tracedeck/phase-2/contracts/sse-protocol.md. Named events:
// session-list, event, marker, manifest, heartbeat (§5).
import type { HttpBindings } from "@hono/node-server";
import type { Hono } from "hono";
import { type SSEMessage, streamSSE } from "hono/streaming";
import type { SessionRegistry } from "./sessions.js";
import type { DashEvent, Sink } from "./types.js";

const HEARTBEAT_MS = 15_000;

/** How far one client may fall behind, in bytes of frames not yet taken by
 *  its socket (live frames queued behind a slow write, plus live events held
 *  while its backlog replays), before it is disconnected. Backlog frames are
 *  paced by the client and never queue. A trace stream is ordered and every
 *  event matters, so a laggard is dropped, not its events: EventSource
 *  reconnects with Last-Event-ID and resumes from its cursor. Before this cap
 *  live writes were fire-and-forget and a stalled client grew the heap
 *  without bound (Node stream docs: a socket that never drains buffers until
 *  the process runs out of memory). */
export const MAX_CLIENT_LAG_BYTES = 8 * 1024 * 1024;

/** Backlog bytes written per event-loop turn. When the client keeps up, each
 *  awaited write settles on a microtask, so without an explicit yield a replay
 *  held the loop for its whole window: up to 2.1 s for a 57 MB window,
 *  measured on the bench after the hydrate fix (2026-12-11). */
const REPLAY_SLICE_BYTES = 1024 * 1024;

/** A frame's SSE `id:` (sse-protocol.md §2): `sink:sessionId:seq`, or
 *  `sink:sessionId:stream:lineNo` for a Plane-2 stream line, whose numbering
 *  is independent of events.jsonl seq. One namespace for both let stream line
 *  9 resume as event 9, and collide with it in the dedup set (Codex P2, PR #8). */
function frameId(e: DashEvent): string {
  return `${e.sink}:${e.sessionId}:${e.kind === "stream" ? "stream:" : ""}${e.seq}`;
}

/** A `Last-Event-ID` as `[sink:sessionId, frame id]`. */
function parseLastEventId(raw: string | undefined): [string, string] | null {
  const m = raw ? /^([^:]+:[^:]+):(?:stream:)?\d+$/.exec(raw.trim()) : null;
  return m ? [m[1] as string, m[0]] : null;
}

/** `since` is a comma-separated list of cursors. sse-protocol.md §1 defines the
 *  query-param form as bare `sessionId:seq`; the SSE `id:`/Last-Event-ID form
 *  (§2) is `sink:sessionId:seq` — required once dual-run means the same
 *  sessionId can exist under both sinks. Both forms are accepted here: a
 *  2-part entry applies to that sessionId under any sink, a 3-part entry
 *  scopes to one sink. */
function parseSince(raw: string | null): { bySessionId: Map<string, number>; byKey: Map<string, number> } {
  const bySessionId = new Map<string, number>();
  const byKey = new Map<string, number>();
  if (!raw) return { bySessionId, byKey };
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const segs = trimmed.split(":");
    if (segs.length === 2) {
      const [sessionId, seqStr] = segs;
      const seq = Number(seqStr);
      if (sessionId && Number.isFinite(seq)) bySessionId.set(sessionId, seq);
    } else if (segs.length === 3) {
      const [sink, sessionId, seqStr] = segs;
      const seq = Number(seqStr);
      if (sink && sessionId && Number.isFinite(seq)) byKey.set(`${sink}:${sessionId}`, seq);
    }
  }
  return { bySessionId, byKey };
}

function sessionListPayload(registry: SessionRegistry): string {
  return JSON.stringify({ protocolV: 1, sessions: registry.listSessions() });
}

export function registerSseRoute(app: Hono, registry: SessionRegistry): void {
  app.get("/api/stream", (c) => {
    const since = parseSince(c.req.query("since") ?? null);
    // EventSource sends the last id it saw when it reconnects; resume after
    // that frame unless the query already carries a cursor for that session.
    const last = parseLastEventId(c.req.header("last-event-id"));
    const resume = last && !since.byKey.has(last[0]) ? last : null;
    const socket = (c.env as HttpBindings | undefined)?.incoming?.socket;
    // `session=<sink:sessionId>` scopes backlog AND live events to one session.
    // Replaces pinning every other session via `since=`, whose URL grows with
    // the session count and blows Node's 16 KB header limit (HTTP 431).
    const only = c.req.query("session") ?? null;
    const inScope = (sink: string, sessionId: string): boolean => only === null || only === `${sink}:${sessionId}`;

    return streamSSE(c, async (stream) => {
      // C1 fix (correctness-findings.md Finding 1): the backlog loop below
      // reads each session's history live, at the moment the loop reaches
      // that session — not a snapshot taken at connect time. A live event for
      // a not-yet-reached session used to land in `state.history` (visible to
      // that session's later backlog read) AND get queued by a separate
      // "live buffer" listener, so it was flushed twice under the same SSE
      // `id:` (sink:sessionId:seq). Fixed by (a) a single listener registered
      // once, for the whole connection lifetime — never unregistered and
      // re-registered mid-stream, which also closes a distinct gap where an
      // event landing between an `off`/`on` swap would've been dropped — and
      // (b) a `sentIds` dedup set consulted by every write path, so no id is
      // ever flushed twice regardless of which path (backlog vs. live) reaches
      // it first.
      // Registered first: a client that leaves mid-backlog must still reach cleanup.
      const aborted = new Promise<void>((resolve) => stream.onAbort(resolve));

      // Back pressure. Every frame goes through one serialized chain, so the
      // response stream takes one write at a time and each write waits for
      // the socket. `lag` counts bytes waiting behind the write in progress;
      // past MAX_CLIENT_LAG_BYTES the client is dropped. The frame being
      // written never counts, so one valid frame larger than the cap (lines up
      // to MAX_LINE_BYTES are kept) still goes out (Codex P2, PR #8). Aborting
      // the stream alone cannot end a response whose socket never drains, so
      // the socket goes too.
      let lag = 0;
      let sinceYield = 0;
      let pending = 0; // frames queued or being written
      let chain: Promise<void> = Promise.resolve();
      const dropIfLagging = (): void => {
        if (lag <= MAX_CLIENT_LAG_BYTES || stream.aborted) return;
        console.warn(`[tracedeck] sse: client ${lag} bytes behind (cap ${MAX_CLIENT_LAG_BYTES}), disconnecting`);
        stream.abort();
        socket?.destroy();
      };
      const send = (msg: SSEMessage & { data: string }): Promise<void> => {
        const size = msg.data.length;
        sinceYield += size;
        // A frame with nothing ahead of it is the write in progress, not lag.
        const behind = pending > 0;
        pending++;
        if (behind) {
          lag += size;
          dropIfLagging();
        }
        chain = chain
          .then(async () => {
            if (behind) lag -= size;
            if (!stream.aborted) await stream.writeSSE(msg);
          })
          .catch(() => undefined)
          .finally(() => {
            pending--;
          });
        return chain;
      };

      const sentIds = new Set<string>();
      const writeDashEvent = (e: DashEvent): Promise<void> => {
        const id = frameId(e);
        if (sentIds.has(id)) return Promise.resolve();
        sentIds.add(id);
        return send({ event: e.kind === "marker" ? "marker" : "event", id, data: JSON.stringify(e) });
      };

      // Buffer live events until backlog replay finishes, so nothing arriving
      // mid-catch-up is lost (sse-protocol.md §3.4: no protocol-visible seam
      // between replayed and live) — `sentIds` above then guarantees whichever
      // path (this buffer's flush, or the backlog read itself) reaches a given
      // id first is the only one that actually sends it. The buffer counts
      // toward `lag`, so a replay the client cannot keep up with is bounded too.
      let buffering = true;
      const liveBuffer: { e: DashEvent; size: number }[] = [];
      const onLiveEvent = (e: DashEvent): void => {
        if (!inScope(e.sink, e.sessionId)) return;
        if (buffering) {
          // The first held event is exempt, as the write in progress is in send().
          const size = liveBuffer.length === 0 ? 0 : JSON.stringify(e).length;
          liveBuffer.push({ e, size });
          lag += size;
          dropIfLagging();
        } else {
          void writeDashEvent(e);
        }
      };
      registry.on("event", onLiveEvent);

      const replayed = new Set<string>();
      const replay = async (sink: Sink, sessionId: string): Promise<void> => {
        const key = `${sink}:${sessionId}`;
        if (!inScope(sink, sessionId) || replayed.has(key)) return;
        replayed.add(key);
        const cursor = since.byKey.get(key) ?? since.bySessionId.get(sessionId);
        let backlog: DashEvent[];
        if (resume?.[0] === key) {
          // Everything after the frame the client last saw, in the order it
          // was sent. Not in the window: the client is further behind than
          // the window reaches, so all of it is newer.
          const all = await registry.fullHistory(sink, sessionId);
          backlog = all.slice(all.findLastIndex((e) => frameId(e) === resume[1]) + 1);
        } else if (cursor !== undefined) {
          backlog = await registry.historySince(sink, sessionId, cursor);
        } else {
          backlog = await registry.fullHistory(sink, sessionId);
        }
        for (const e of backlog) {
          if (stream.aborted) break;
          await writeDashEvent(e);
          if (sinceYield >= REPLAY_SLICE_BYTES) {
            sinceYield = 0;
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
        }
      };

      // The boot scan runs after listen (INC-2026-12-008), so a session may be
      // indexed after this client connected. Replay it when it is, in order,
      // on the same dedup path; registered before the connect-time loop so a
      // session indexed mid-loop is never missed.
      let replays = Promise.resolve();
      const onSessionIndexed = (s: { sink: Sink; sessionId: string }): void => {
        replays = replays.then(() => replay(s.sink, s.sessionId)).catch(() => undefined);
      };
      registry.on("session-indexed", onSessionIndexed);

      await send({ event: "session-list", data: sessionListPayload(registry) });

      for (const info of registry.listSessions()) {
        if (stream.aborted) break;
        await replay(info.sink, info.sessionId);
      }
      await replays;

      buffering = false;
      for (const { e, size } of liveBuffer) {
        lag -= size;
        if (!stream.aborted) await writeDashEvent(e);
      }
      liveBuffer.length = 0;

      const onSessionListChanged = (): void => {
        void send({ event: "session-list", data: sessionListPayload(registry) });
      };
      const onManifest = (m: { sink: Sink; sessionId: string; seq: number }): void => {
        if (!inScope(m.sink, m.sessionId)) return;
        void send({ event: "manifest", id: `${m.sink}:${m.sessionId}:${m.seq}`, data: JSON.stringify(m) });
      };

      registry.on("session-list-changed", onSessionListChanged);
      registry.on("manifest", onManifest);

      const heartbeat = setInterval(() => {
        void send({ event: "heartbeat", data: JSON.stringify({ ts: new Date().toISOString() }) });
      }, HEARTBEAT_MS);

      await aborted;

      clearInterval(heartbeat);
      registry.off("event", onLiveEvent);
      registry.off("session-indexed", onSessionIndexed);
      registry.off("session-list-changed", onSessionListChanged);
      registry.off("manifest", onManifest);
    });
  });
}
