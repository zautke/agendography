import { connectSse } from "./sse";
import { startMockStream } from "./mockStream";
import { sessionListStore } from "../stores/sessionListStore";

const PROBE_TIMEOUT_MS = 1200;
const USE_MOCK = import.meta.env.VITE_USE_MOCK === "true";

/** Picks the live server (GET /api/sessions probe) when reachable. On probe
 *  failure: falls back to the in-browser mock stream only when explicitly
 *  opted into via VITE_USE_MOCK=true (dev convenience); otherwise surfaces a
 *  real "error" connection state so an actual server outage is never
 *  silently masked as live-looking fake data. */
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
    if (USE_MOCK) return startMockStream();
    sessionListStore.getState().setConnectionStatus("error");
    return () => {};
  }
}
