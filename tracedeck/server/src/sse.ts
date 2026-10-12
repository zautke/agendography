// ONE multiplexed SSE endpoint: GET /api/stream?since=<sink:sessionId:seq,...>
// per docs/blackboard/tracedeck/phase-2/contracts/sse-protocol.md. Named events:
// session-list, event, marker, manifest, heartbeat (§5).
import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { SessionRegistry } from "./sessions.js";
import type { DashEvent, Sink } from "./types.js";

const HEARTBEAT_MS = 15_000;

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
      const sentIds = new Set<string>();
      const writeDashEvent = async (e: DashEvent): Promise<void> => {
        const id = `${e.sink}:${e.sessionId}:${e.seq}`;
        if (sentIds.has(id)) return;
        sentIds.add(id);
        await stream.writeSSE({
          event: e.kind === "marker" ? "marker" : "event",
          id,
          data: JSON.stringify(e),
        });
      };

      // Buffer live events until backlog replay finishes, so nothing arriving
      // mid-catch-up is lost (sse-protocol.md §3.4: no protocol-visible seam
      // between replayed and live) — `sentIds` above then guarantees whichever
      // path (this buffer's flush, or the backlog read itself) reaches a given
      // id first is the only one that actually sends it.
      let buffering = true;
      const liveBuffer: DashEvent[] = [];
      const onLiveEvent = (e: DashEvent): void => {
        if (!inScope(e.sink, e.sessionId)) return;
        if (buffering) {
          liveBuffer.push(e);
        } else {
          void writeDashEvent(e).catch(() => undefined);
        }
      };
      registry.on("event", onLiveEvent);

      await stream.writeSSE({ event: "session-list", data: sessionListPayload(registry) });

      for (const info of registry.listSessions()) {
        if (!inScope(info.sink, info.sessionId)) continue;
        const cursor = since.byKey.get(`${info.sink}:${info.sessionId}`) ?? since.bySessionId.get(info.sessionId);
        const backlog =
          cursor !== undefined
            ? registry.historySince(info.sink, info.sessionId, cursor)
            : registry.fullHistory(info.sink, info.sessionId);
        for (const e of backlog) {
          if (stream.aborted) break;
          await writeDashEvent(e);
        }
      }

      buffering = false;
      for (const e of liveBuffer) {
        if (!stream.aborted) await writeDashEvent(e);
      }
      liveBuffer.length = 0;

      const onSessionListChanged = (): void => {
        void stream.writeSSE({ event: "session-list", data: sessionListPayload(registry) }).catch(() => undefined);
      };
      const onManifest = (m: { sink: Sink; sessionId: string; seq: number }): void => {
        if (!inScope(m.sink, m.sessionId)) return;
        void stream
          .writeSSE({
            event: "manifest",
            id: `${m.sink}:${m.sessionId}:${m.seq}`,
            data: JSON.stringify(m),
          })
          .catch(() => undefined);
      };

      registry.on("session-list-changed", onSessionListChanged);
      registry.on("manifest", onManifest);

      const heartbeat = setInterval(() => {
        void stream.writeSSE({ event: "heartbeat", data: JSON.stringify({ ts: new Date().toISOString() }) }).catch(() => undefined);
      }, HEARTBEAT_MS);

      await new Promise<void>((resolve) => {
        stream.onAbort(() => resolve());
      });

      clearInterval(heartbeat);
      registry.off("event", onLiveEvent);
      registry.off("session-list-changed", onSessionListChanged);
      registry.off("manifest", onManifest);
    });
  });
}
