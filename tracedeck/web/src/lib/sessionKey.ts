import type { DashEvent } from "../types/dashEvent";

/** A session is only uniquely identified by (sink, sessionId) — the dual-run
 *  hook migration window means both sinks can observe the same sessionId
 *  concurrently with independent seq counters (sse-protocol.md §2). Every
 *  route/store keys on this composite, never sessionId alone. */
export type SessionKey = string;

export function makeSessionKey(sink: DashEvent["sink"], sessionId: string): SessionKey {
  return `${sink}:${sessionId}`;
}

export function parseSessionKey(key: SessionKey): { sink: DashEvent["sink"]; sessionId: string } {
  const idx = key.indexOf(":");
  const sink = key.slice(0, idx);
  const sessionId = key.slice(idx + 1);
  if (sink !== "tracecap" && sink !== "legacy") {
    throw new Error(`invalid session key: ${key}`);
  }
  return { sink, sessionId };
}
