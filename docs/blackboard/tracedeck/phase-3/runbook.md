# runbook.md — tracedeck V1 start / stop / verify

Author: Integration Engineer. Date 2026-07-07. Covers both the current DUAL-RUN capture state and the post-cutover state. All commands run from `apps/tracedeck/` unless noted.

## 0. One-time setup

```
cd apps/tracedeck
pnpm install          # workspace root — installs server + web together
```

`.env` / `.env.example` already contain all 9 SSoT keys (`docs/blackboard/tracedeck/phase-2/env-ssot.md`) — nothing to fill in for local dev.

## 1. Start the stack

```
pnpm grafana:up        # otel-lgtm container (Grafana :12300, OTLP gRPC :14317, OTLP HTTP :14318)
pnpm dev                # server (:14550) + web dev server (:14551), concurrently
```

Open `http://localhost:14551` for the dashboard (Vite dev server, proxies `/api/*` to the server on 14550). Open `http://localhost:12300` directly for the raw Grafana UI, or the app's own `/grafana` route (embeds both dashboards via iframe).

`pnpm dev` runs `scripts/dev.mjs`, a 3-line Node child_process wrapper — no `concurrently`/`npm-run-all` dependency added; SIGINT/SIGTERM propagate to both child processes.

## 2. Stop the stack

```
Ctrl-C                  # stops pnpm dev (both server + web)
pnpm grafana:down        # stops + removes the otel-lgtm container
```

Grafana has an independent lifecycle (architecture.md §2) — it is never stopped by `pnpm dev`/Ctrl-C, and its own persistence (Tempo/Prometheus data) lives in the container's filesystem, gone on `down` (fine for V1's disposable-dev-data posture).

## 3. Verify — quick health checks

```
curl -s http://127.0.0.1:14550/healthz                 # {"ok":true}
curl -s http://127.0.0.1:14550/api/sessions             # session list, both sink types
curl -s http://127.0.0.1:12300/api/health                # Grafana health (allow ~30-60s cold start)
docker ps --filter name=tracedeck                        # otel-lgtm container Up (healthy)
```

## 4. Verify — full check gate (typecheck + test + build, both packages)

```
pnpm check
```

Runs, in order: server `typecheck` → server `test` (vitest) → server `build` (tsc) → web `typecheck` (tsc -b) → web `build` (tsc -b && vite build). All five must pass; this is the Phase-3 gate item 3 command, run from the workspace root (no per-package `cd`s needed).

## 5. Confirming live tracecap capture (current DUAL-RUN state)

Every Claude Code session on this host is captured to **both** sinks right now (`settings/global/claude-settings.json`'s `hooks` block still has both the legacy `trace-hook.py` and tracecap's `trace_entry.py` wired — 10 entries each, one per hook type). To confirm a specific session is live in tracecap:

```
# 1. Find the session's tracecap sink directory (session_id = Claude Code's own session id)
ls "C:\Users\me\.claude\traces\<session_id>"           # events.jsonl, .offsets.json, .lock present

# 2. Tail the raw sink file directly (ground truth, bypasses the server)
tail -f "C:\Users\me\.claude\traces\<session_id>\events.jsonl"

# 3. Confirm the server sees it too
curl -s http://127.0.0.1:14550/api/sessions | grep -A5 "<session_id>"
#   -> look for {"sink":"tracecap","sessionId":"<session_id>","status":"live",...}

# 4. Watch it stream live (scope `since` to this session's current lastSeq to avoid
#    a large full-history replay of every other live session on the host):
curl -N "http://127.0.0.1:14550/api/stream?since=tracecap:<session_id>:<lastSeq>"
```

Measured live latency (event append in `events.jsonl` → arrival on the SSE stream), captured 2026-07-07 against this exact session (`b3c3c162-bbac-405c-af15-b2216f373725`): **14-42ms**, consistently, well under the 2s target. Full transcript + method: `docs/blackboard/tracedeck/phase-3/e2e-smoke.md`. Note: the *first* few events after connecting can take longer (the endpoint sends full/backlog history for every other live session on the host before going live-only, per sse-protocol.md §3) — this is a one-time per-connection catch-up cost, not the live-path latency; scope `since` per session to minimize it.

## 6. Post-cutover state (after `A0_7`, legacy hook entries removed)

Once the tracecap Port Engineer's hook-cutover gate passes (`A0_6` = 3/3 parity, `A0_7` = cutover executed, timestamped backup taken), `settings/global/claude-settings.json`'s `hooks` block will carry only the 10 `trace_entry.py` entries — the legacy `trace-hook.py` entries are removed. Post-cutover:

- New sessions only ever appear under `sink:"tracecap"` in `/api/sessions` — no new `sink:"legacy"` entries will be created (existing legacy sink directories under `TRACE_ROOT` remain readable/browsable, they simply stop growing).
- Steps 1-4 above are unchanged except there is no second (`legacy`) sink entry to dual-check for new sessions.
- If a regression is suspected, the Live-Capture Sentinel lane's continuous check (task-dag.md) is the fastest signal; a manual fallback is re-running step 5 above against a fresh session.

## 7. Production build (not yet wired end-to-end — residual gap)

```
pnpm build     # server tsc build + web vite build (web/dist)
pnpm start     # runs server/dist/index.js
```

**Known gap, flagged not fixed (out of this lane's edit scope — `server/src` is owned by the Stream Server Engineer lane):** `server/src/index.ts` does not yet serve `web/dist` as static files in production — its own comment states this is deferred ("static web/dist serving is added in production once the web lane ships a build"). `pnpm start` today boots only the API/SSE server; there is no production static-file listener yet. For a full prod smoke test today, run the web build's `pnpm --filter web run preview` (Vite's own static preview server) alongside `pnpm start`, on two ports, until the server lane adds `serveStatic`. Track this as a residual risk for the next phase's static-serving task.

## 8. Fixtures for local dev / tests

Three real legacy sessions ship under `server/test/fixtures/legacy/` (all three include subagent sidechains with `agent_id`, satisfying `A0_6`'s parity-diff needs). No separate tracecap-format fixture directory was added: `server/test/adapter.test.ts`'s tracecap-adapter tests build synthetic in-memory envelopes directly (no file fixture needed), and `web/src/lib/mockFixtures.ts` already ships its own self-contained synthetic tracecap-shaped seed (`buildTracecapSeed()`, grounded in this program's own real concurrent-subagent session) for the web's mock-first dev mode — adding a third, redundant fixture source was judged unnecessary duplication.
