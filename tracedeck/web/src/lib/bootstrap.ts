import { connectSse } from "./sse";
import { startMockStream } from "./mockStream";
import { sessionListStore } from "../stores/sessionListStore";

const PROBE_TIMEOUT_MS = 1200;

/** Picks the live server (GET /api/sessions probe) when reachable, else falls
 *  back to the in-browser mock stream — this is what lets the dashboard
 *  render today, before the tracedeck server + tracecap are wired, without
 *  any component being aware which source is active. */
export async function bootstrapDataSource(): Promise<() => void> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

  try {
    const res = await fetch("/api/sessions", { signal: controller.signal });
    window.clearTimeout(timeout);
    if (!res.ok) throw new Error(`probe failed: ${res.status}`);
    const handle = connectSse(() => {
      sessionListStore.getState().setConnectionStatus("error");
    });
    return () => handle.close();
  } catch {
    window.clearTimeout(timeout);
    return startMockStream();
  }
}
