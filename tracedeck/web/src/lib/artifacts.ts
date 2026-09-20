import { readNumber, readObject, readString } from "./raw";

/** One entry from a session manifest's `artifacts` map (ux-plan.md (c).3 —
 *  ArtifactsBrowser). Legacy manifests carry this map keyed by a path that
 *  already includes the "artifacts/" prefix (verified against real sink
 *  data); tracecap manifests carry no `artifacts` key at all as of this
 *  writing — its own artifacts directory is explicitly "not yet wired"
 *  (sse-protocol.md §6) — so `parseManifestArtifacts` correctly yields an
 *  empty list for tracecap sessions rather than guessing at an unshipped
 *  shape. */
export interface ArtifactEntry {
  /** Path relative to the session's artifacts root, passed verbatim to
   *  GET /api/sessions/:id/artifacts/<relPath> (never the raw manifest key,
   *  which still carries the "artifacts/" root segment itself). */
  relPath: string;
  bytes: number | null;
  kind: string | null;
  capturedAt: string | null;
}

const ARTIFACTS_PREFIX = "artifacts/";

export function parseManifestArtifacts(manifest: unknown): ArtifactEntry[] {
  const obj = readObject(manifest);
  const artifacts = obj ? readObject(obj.artifacts) : null;
  if (!artifacts) return [];
  const entries: ArtifactEntry[] = [];
  for (const [key, value] of Object.entries(artifacts)) {
    const v = readObject(value);
    entries.push({
      relPath: key.startsWith(ARTIFACTS_PREFIX) ? key.slice(ARTIFACTS_PREFIX.length) : key,
      bytes: v ? readNumber(v.bytes) : null,
      kind: v ? readString(v.kind) : null,
      capturedAt: v ? readString(v.captured_at) : null,
    });
  }
  return entries;
}

/** GET /api/sessions/:id/artifacts/* per sse-protocol.md §6 — path-traversal
 *  guarded server-side; the client only needs to encode each segment. */
export function artifactUrl(sink: string, sessionId: string, relPath: string): string {
  const encodedPath = relPath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `/api/sessions/${encodeURIComponent(sessionId)}/artifacts/${encodedPath}?sink=${encodeURIComponent(sink)}`;
}

export type ArtifactPreviewKind = "image" | "text" | "binary";

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg"]);
const BINARY_EXT = new Set(["zip", "gz", "tar", "pdf", "exe", "dll", "wasm", "woff", "woff2"]);

/** No response Content-Type is set by the server route (a raw `c.body()`
 *  passthrough) — preview kind is inferred from the filename extension
 *  client-side rather than trusting a header that isn't sent. */
export function previewKindOf(relPath: string): ArtifactPreviewKind {
  const ext = relPath.split(".").pop()?.toLowerCase() ?? "";
  if (IMAGE_EXT.has(ext)) return "image";
  if (BINARY_EXT.has(ext)) return "binary";
  return "text";
}

export function formatBytes(n: number | null): string {
  if (n === null) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
