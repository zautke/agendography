// tracedeck server: single Hono + @hono/node-server process serving SSE + REST
// (architecture.md §2 — one process, no split API/static topology; static
// web/dist serving is added in production once the web lane ships a build).
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { env } from "./env.js";
import { registerRestRoutes } from "./routes.js";
import { SessionRegistry } from "./sessions.js";
import { registerSseRoute } from "./sse.js";

const registry = new SessionRegistry(env.TRACE_DIR, env.TRACE_ROOT);

const app = new Hono();
// Liveness answers as soon as the port is open; ready/indexed/total report the
// background boot index of the sinks (INC-2026-12-008).
app.get("/healthz", (c) => c.json({ ok: true, ...registry.scanStatus() }));
registerSseRoute(app, registry);
registerRestRoutes(app, registry);
if (env.WEB_ROOT) {
  app.use("/*", serveStatic({ root: env.WEB_ROOT }));
  app.get("/*", serveStatic({ path: `${env.WEB_ROOT}/index.html` }));
}

// 127.0.0.1-only binding — no CORS relaxation, no auth (V1 localhost-only
// posture, sse-protocol.md §6).
const server = serve({ fetch: app.fetch, port: env.TRACEDECK_SERVER_PORT, hostname: env.TRACEDECK_SERVER_HOST }, (info) => {
  console.log(`tracedeck server listening on http://${env.TRACEDECK_SERVER_HOST}:${info.port}`);
  // Index the sinks only once listening: the scan is proportional to session
  // count and must never hold the port closed.
  const t0 = Date.now();
  registry.start().then(
    () => console.log(`[tracedeck] boot scan complete: ${registry.scanStatus().indexed} sessions in ${Date.now() - t0} ms`),
    (err: unknown) => console.error("[tracedeck] boot scan failed:", err),
  );
});

function shutdown(): void {
  server.close();
  void registry.stop();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
