import { useEffect } from "react";
import type { SessionSummary } from "../types/dashEvent";
import { connectSse } from "./sse";
import { fetchSessionSummaries } from "./sessionsApi";
import { parseSessionKey, type SessionKey } from "./sessionKey";
import { sessionListStore } from "../stores/sessionListStore";

/** Builds a `since=` cursor list (sse-protocol.md §1/§2) that pins every
 *  known session OTHER than the viewed one at its current `lastSeq`, so the
 *  server's backlog loop (server/src/sse.ts) returns zero backlog for them.
 *  The viewed session is deliberately omitted so it gets a full replay of
 *  its own history — which is what opening a session view is for. This is
 *  the fix for QG1's top finding: an unscoped connection replays every
 *  session on the host on every connect/reconnect, not just the one being
 *  looked at. */
export function buildScopedSince(sessions: SessionSummary[], viewedSink: string, viewedSessionId: string): string {
  const parts: string[] = [];
  for (const s of sessions) {
    if (s.sink === viewedSink && s.sessionId === viewedSessionId) continue;
    parts.push(`${s.sink}:${s.sessionId}:${s.lastSeq}`);
  }
  return parts.join(",");
}

/** Opens one /api/stream connection scoped to `sessionKey`, for the
 *  lifetime of the calling component. Every other known session is pinned
 *  at its current cursor first (see `buildScopedSince`) so only the viewed
 *  session's backlog replays. The server still multiplexes all sessions'
 *  *live* events over this one connection once caught up (sse-protocol.md
 *  §1 — one endpoint, no per-connection session filter exists) — full
 *  wire-level isolation to a single session would need a server-side
 *  `sessions=` filter, which does not exist today; this hook only fixes the
 *  backlog-replay cost, not that residual live-event fan-in. */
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
        const since = buildScopedSince(sessions, sink, sessionId);
        handle = connectSse(() => sessionListStore.getState().setConnectionStatus("error"), since);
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
