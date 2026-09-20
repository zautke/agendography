import { sessionListStore } from "../stores/sessionListStore";
import { getOrCreateSessionStore } from "../stores/registry";
import { makeSessionKey } from "./sessionKey";
import {
  LEGACY_SESSION_ID,
  TRACECAP_SESSION_ID,
  buildTracecapLiveTailEvent,
  buildTracecapSeed,
  legacyWorkedExamples,
} from "./mockFixtures";

const LIVE_TAIL_INTERVAL_MS = 2500;

/** Local, in-browser stand-in for GET /api/stream (sse-protocol.md), used
 *  until the tracedeck server + tracecap are live. Feeds the exact same
 *  per-session stores and DashEvent shape a real SSE connection would —
 *  swapping this for lib/sse.ts at integration time changes zero component
 *  code (see lib/bootstrap.ts).
 *
 *  Idempotent: React 19 StrictMode double-invokes effects in dev
 *  (mount -> cleanup -> mount), and bootstrapDataSource's effect body is
 *  async, so both invocations reach this function before either's cleanup
 *  can prevent it. Without a guard, the seed batch would be ingested twice
 *  into the same module-level session stores, duplicating every seq. */
let started = false;

export function startMockStream(): () => void {
  if (started) return () => {};
  started = true;

  const legacyKey = makeSessionKey("legacy", LEGACY_SESSION_ID);
  const tracecapKey = makeSessionKey("tracecap", TRACECAP_SESSION_ID);

  const legacyEvents = legacyWorkedExamples();
  const tracecapSeed = buildTracecapSeed();

  sessionListStore.getState().setSessions(1, [
    {
      sink: "legacy",
      sessionId: LEGACY_SESSION_ID,
      status: "ended",
      lastSeq: legacyEvents.at(-1)?.seq ?? 0,
      cwd: "C:\\Users\\me\\dev\\harness",
      startedAt: "2026-07-04T02:13:26Z",
      lastTs: "2026-07-04T03:02:11Z",
      agentKind: "claude",
    },
    {
      sink: "tracecap",
      sessionId: TRACECAP_SESSION_ID,
      status: "live",
      lastSeq: tracecapSeed.at(-1)?.seq ?? 0,
      cwd: "C:\\Users\\me\\trace-capture-implementation-q2le8e",
      startedAt: new Date(Date.parse("2026-07-07T12:00:00Z")).toISOString(),
      lastTs: new Date().toISOString(),
      agentKind: "claude",
    },
  ]);
  sessionListStore.getState().setConnectionStatus("mock");

  const legacyStore = getOrCreateSessionStore(legacyKey);
  legacyStore.ingest(legacyEvents);
  legacyStore.store.getState().markEnded();

  const tracecapStore = getOrCreateSessionStore(tracecapKey);
  tracecapStore.ingest(tracecapSeed);

  const interval = window.setInterval(() => {
    const evt = buildTracecapLiveTailEvent();
    tracecapStore.ingest([evt]);
    const current = sessionListStore.getState().bySessionKey.get(tracecapKey);
    if (current) {
      sessionListStore.getState().setSessions(1, [{ ...current, lastSeq: evt.seq, lastTs: evt.ts }]);
    }
  }, LIVE_TAIL_INTERVAL_MS);

  return () => window.clearInterval(interval);
}
