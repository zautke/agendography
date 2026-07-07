import { z } from "zod";
import { SessionSummary } from "../types/dashEvent";

const SessionsResponse = z.object({ sessions: z.array(SessionSummary) });

/** GET /api/sessions — REST companion to the SSE `session-list` frame, same
 *  shape (sse-protocol.md §6). Used for the cold-load session list (so
 *  SessionList doesn't need to hold the full /api/stream firehose open just
 *  to show badges) and to learn every known session's current `lastSeq`
 *  before opening a scoped /api/stream connection (see sessionStream.ts). */
export async function fetchSessionSummaries(signal?: AbortSignal): Promise<SessionSummary[]> {
  const res = await fetch("/api/sessions", signal ? { signal } : {});
  if (!res.ok) throw new Error(`GET /api/sessions failed: ${res.status}`);
  const parsed = SessionsResponse.safeParse(await res.json());
  if (!parsed.success) throw new Error("GET /api/sessions: unexpected response shape");
  return parsed.data.sessions;
}
