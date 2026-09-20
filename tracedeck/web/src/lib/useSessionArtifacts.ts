import { useEffect, useState } from "react";
import { parseSessionKey, type SessionKey } from "./sessionKey";
import { parseManifestArtifacts, type ArtifactEntry } from "./artifacts";

const cache = new Map<SessionKey, Promise<ArtifactEntry[]>>();

function fetchArtifacts(sessionKey: SessionKey): Promise<ArtifactEntry[]> {
  const cached = cache.get(sessionKey);
  if (cached) return cached;
  const { sink, sessionId } = parseSessionKey(sessionKey);
  const promise = fetch(`/api/sessions/${encodeURIComponent(sessionId)}/manifest?sink=${encodeURIComponent(sink)}`)
    .then((res) => (res.ok ? (res.json() as Promise<unknown>) : null))
    .then((body) => parseManifestArtifacts(body))
    .catch(() => []);
  cache.set(sessionKey, promise);
  return promise;
}

/** Session-level artifact list backing the Inspector's Artifacts tab
 *  (ux-plan.md (c).3). Fetched once per session and cached module-wide — a
 *  session's manifest can grow new artifacts mid-run, but there is no
 *  present consumer of the `manifest` SSE pointer event to invalidate this
 *  cache on (sse.ts's own comment: "acknowledged but not deep-fetched in
 *  V1"), so this shares that same documented V1 limitation rather than
 *  inventing a new invalidation path for it. */
export function useSessionArtifacts(sessionKey: SessionKey): { loading: boolean; artifacts: ArtifactEntry[] } {
  // Keyed by the session the result belongs to (not reset synchronously in
  // the effect) so "loading" is derived by comparing keys during render,
  // rather than a setState call at the top of the effect body.
  const [result, setResult] = useState<{ key: SessionKey; artifacts: ArtifactEntry[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchArtifacts(sessionKey).then((artifacts) => {
      if (!cancelled) setResult({ key: sessionKey, artifacts });
    });
    return () => {
      cancelled = true;
    };
  }, [sessionKey]);

  const loading = result?.key !== sessionKey;
  return { loading, artifacts: loading ? [] : (result?.artifacts ?? []) };
}
