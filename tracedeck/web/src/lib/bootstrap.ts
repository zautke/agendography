import { startMockStream } from "./mockStream";
import { fetchSessionSummaries } from "./sessionsApi";
import { sessionListStore } from "../stores/sessionListStore";

const PROBE_TIMEOUT_MS = 1200;
export const USE_MOCK = import.meta.env.VITE_USE_MOCK === "true";

/** Picks the live server (GET /api/sessions probe) when reachable. On probe
 *  failure: falls back to the in-browser mock stream only when explicitly
 *  opted into via VITE_USE_MOCK=true (dev convenience); otherwise surfaces a
 *  real "error" connection state so an actual server outage is never
 *  silently masked as live-looking fake data.
 *
 *  Does NOT open the /api/stream firehose itself (QG1 finding: an
 *  always-open unscoped connection replays every session's full history on
 *  every app load). SessionList polls GET /api/sessions for metadata/badges
 *  (SessionList.tsx); SessionPage opens its own scoped connection for the
 *  one session it's viewing (sessionStream.ts). This bootstrap only seeds
 *  the initial session list from the same probe response, so the list has
 *  data to show before either of those kicks in. */
export async function bootstrapDataSource(): Promise<() => void> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

  try {
    const sessions = await fetchSessionSummaries(controller.signal);
    window.clearTimeout(timeout);
    sessionListStore.getState().setSessions(1, sessions);
    sessionListStore.getState().setConnectionStatus("live");
    return () => {};
  } catch {
    window.clearTimeout(timeout);
    if (USE_MOCK) return startMockStream();
    sessionListStore.getState().setConnectionStatus("error");
    return () => {};
  }
}
