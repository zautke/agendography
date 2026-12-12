// REST companions to the SSE stream, per sse-protocol.md §6. All routes are
// 127.0.0.1-only by construction (bound in index.ts) — no CORS, no auth (V1
// localhost-only posture).
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Hono } from "hono";
import type { SessionRegistry } from "./sessions.js";
import type { Sink } from "./types.js";

/** :id alone doesn't disambiguate a dual-run session_id collision across
 *  sinks (a real DUAL-RUN scenario, not just a hypothetical — see
 *  sse-protocol.md §2). An optional `?sink=` query param disambiguates;
 *  absent it, tracecap is tried first, then legacy — additive to the frozen
 *  route shape, not a deviation from it. */
function resolveSink(requested: string | undefined, registry: SessionRegistry, sessionId: string): Sink | undefined {
  if (requested === "tracecap" || requested === "legacy") {
    return registry.getSessionDir(requested, sessionId) !== undefined ? requested : undefined;
  }
  if (registry.getSessionDir("tracecap", sessionId) !== undefined) return "tracecap";
  if (registry.getSessionDir("legacy", sessionId) !== undefined) return "legacy";
  return undefined;
}

/** Path-traversal guard, binding per sse-protocol.md §6: resolve requested
 *  path against the artifacts root, then reject unless the resolved absolute
 *  path still starts with root + separator. Never string-match on `..` alone —
 *  insufficient on Windows (%2e%2e, mixed separators, 8.3 short names). */
function safeResolveArtifact(root: string, requested: string): string | null {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, requested);
  const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;
  if (resolved === resolvedRoot || resolved.startsWith(prefix)) return resolved;
  return null;
}

export function registerRestRoutes(app: Hono, registry: SessionRegistry): void {
  app.get("/api/sessions", (c) => {
    return c.json({ sessions: registry.listSessions() });
  });

  app.get("/api/sessions/:id/manifest", (c) => {
    const sessionId = c.req.param("id");
    const sink = resolveSink(c.req.query("sink"), registry, sessionId);
    if (!sink) return c.json({ error: "unknown session" }, 404);
    const manifest = registry.getManifestBody(sink, sessionId);
    if (manifest === undefined) return c.json({ error: "no manifest for session" }, 404);
    return c.json(manifest as object);
  });

  app.get("/api/sessions/:id/artifacts/:artifactPath{.+}", (c) => {
    const sessionId = c.req.param("id");
    const artifactPath = c.req.param("artifactPath");
    const sink = resolveSink(c.req.query("sink"), registry, sessionId);
    if (!sink) return c.json({ error: "unknown session" }, 404);
    const sessionDir = registry.getSessionDir(sink, sessionId);
    if (!sessionDir) return c.json({ error: "unknown session" }, 404);
    const artifactsRoot = path.join(sessionDir, "artifacts");
    const resolved = safeResolveArtifact(artifactsRoot, artifactPath);
    if (!resolved) return c.json({ error: "forbidden" }, 403);
    if (!existsSync(resolved) || !statSync(resolved).isFile()) return c.json({ error: "not found" }, 404);
    const body = readFileSync(resolved);
    return c.body(body);
  });

  app.get("/api/sessions/:id/raw", async (c) => {
    const sessionId = c.req.param("id");
    const seqParam = c.req.query("seq");
    const seq = seqParam === undefined ? NaN : Number(seqParam);
    if (!Number.isFinite(seq)) return c.json({ error: "seq is required" }, 400);
    const sink = resolveSink(c.req.query("sink"), registry, sessionId);
    if (!sink) return c.json({ error: "unknown session" }, 404);
    const raw = await registry.getRawBySeq(sink, sessionId, seq);
    if (raw === undefined) return c.json({ error: "seq not seen" }, 404);
    return c.json({ sink, sessionId, seq, raw } as object);
  });
}
