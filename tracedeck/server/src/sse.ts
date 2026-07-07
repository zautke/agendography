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

    return streamSSE(c, async (stream) => {
      const writeDashEvent = async (e: DashEvent): Promise<void> => {
        await stream.writeSSE({
          event: e.kind === "marker" ? "marker" : "event",
          id: `${e.sink}:${e.sessionId}:${e.seq}`,
          data: JSON.stringify(e),
        });
      };

      // Buffer events emitted while catch-up is still being written, so
      // nothing is lost or double-sent across the seam (sse-protocol.md §3.4:
      // no protocol-visible seam between replayed and live).
      const liveBuffer: DashEvent[] = [];
      const bufferEvent = (e: DashEvent): void => {
        liveBuffer.push(e);
      };
      registry.on("event", bufferEvent);

      await stream.writeSSE({ event: "session-list", data: sessionListPayload(registry) });

      for (const info of registry.listSessions()) {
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

      registry.off("event", bufferEvent);
      for (const e of liveBuffer) {
        if (!stream.aborted) await writeDashEvent(e);
      }

      const onLiveEvent = (e: DashEvent): void => {
        void writeDashEvent(e).catch(() => undefined);
      };
      const onSessionListChanged = (): void => {
        void stream.writeSSE({ event: "session-list", data: sessionListPayload(registry) }).catch(() => undefined);
      };
      const onManifest = (m: { sink: Sink; sessionId: string; seq: number }): void => {
        void stream
          .writeSSE({
            event: "manifest",
            id: `${m.sink}:${m.sessionId}:${m.seq}`,
            data: JSON.stringify(m),
          })
          .catch(() => undefined);
      };

      registry.on("event", onLiveEvent);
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
