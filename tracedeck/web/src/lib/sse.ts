import { DashEvent, SessionListPayload } from "../types/dashEvent";
import { sessionListStore } from "../stores/sessionListStore";
import { getOrCreateSessionStore } from "../stores/registry";
import { makeSessionKey } from "./sessionKey";

export interface SseHandle {
  close: () => void;
}

/** EventSource client for GET /api/stream, per
 *  docs/blackboard/tracedeck/phase-2/contracts/sse-protocol.md.
 *  Parses named events into DashEvents and feeds the per-session stores;
 *  `manifest` is acknowledged but not deep-fetched in V1 (no present
 *  consumer beyond the session-list badge fields already on SessionSummary).
 *
 *  `since` (optional): the `since=` query value (sse-protocol.md §1/§2,
 *  comma-separated `sink:sessionId:seq` cursors) for resuming a stream.
 *  `session` (optional): `sink:sessionId`; the server then limits backlog,
 *  live events and manifest frames to that one session (see
 *  sessionStream.ts), which keeps the URL constant-size however many
 *  sessions the host holds. */
export function connectSse(onFatalError: () => void, since?: string, session?: string): SseHandle {
  const params = new URLSearchParams();
  if (since) params.set("since", since);
  if (session) params.set("session", session);
  const url = params.size ? `/api/stream?${params}` : "/api/stream";
  const es = new EventSource(url);

  es.addEventListener("session-list", (e) => {
    const msgEvent = e as MessageEvent<string>;
    const parsed = SessionListPayload.safeParse(JSON.parse(msgEvent.data));
    if (!parsed.success) return;
    sessionListStore.getState().setSessions(parsed.data.protocolV, parsed.data.sessions);
    sessionListStore.getState().setConnectionStatus("live");
  });

  const handleEventFrame = (e: Event): void => {
    const msgEvent = e as MessageEvent<string>;
    let json: unknown;
    try {
      json = JSON.parse(msgEvent.data);
    } catch {
      return;
    }
    const parsed = DashEvent.safeParse(json);
    if (!parsed.success) return;
    const evt = parsed.data;
    const key = makeSessionKey(evt.sink, evt.sessionId);
    getOrCreateSessionStore(key).ingest([evt]);
  };
  es.addEventListener("event", handleEventFrame);
  es.addEventListener("marker", handleEventFrame);

  es.onerror = () => {
    if (es.readyState === EventSource.CLOSED) {
      onFatalError();
    }
  };

  return {
    close: () => es.close(),
  };
}
