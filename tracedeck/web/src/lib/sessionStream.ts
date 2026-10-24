import { useEffect } from "react";
import { connectSse } from "./sse";
import { fetchSessionSummaries } from "./sessionsApi";
import { parseSessionKey, type SessionKey } from "./sessionKey";
import { sessionListStore } from "../stores/sessionListStore";

/** Opens one /api/stream connection scoped to `sessionKey`, for the
 *  lifetime of the calling component. The server's `session=` filter limits
 *  both backlog replay and live events to the viewed session. */
export function useScopedSessionStream(sessionKey: SessionKey, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let handle: ReturnType<typeof connectSse> | undefined;
    const { sink, sessionId } = parseSessionKey(sessionKey);

    void fetchSessionSummaries()
      .then((sessions) => {
        if (cancelled) return;
        sessionListStore.getState().setSessions(1, sessions);
        // Server-side scope: only this session's backlog + live events. A
        // `since=` pin list grows with the session count and overflows the
        // request-header limit (HTTP 431) past a few hundred sessions.
        handle = connectSse(() => sessionListStore.getState().setConnectionStatus("error"), undefined, `${sink}:${sessionId}`);
        sessionListStore.getState().setConnectionStatus("live");
      })
      .catch(() => {
        if (!cancelled) sessionListStore.getState().setConnectionStatus("error");
      });

    return () => {
      cancelled = true;
      handle?.close();
    };
  }, [sessionKey, enabled]);
}
