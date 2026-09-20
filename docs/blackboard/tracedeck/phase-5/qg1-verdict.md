# QG1 (Product/UX) Verdict — TRC-005, tracedeck V1

Author: Quality Gate 1 (Product/UX), read-only reviewer. Date 2026-07-07.
Scope: items 5, 6, 8, 12 of the Phase-5 12-item checklist. All work done against
the MAIN checkout `C:\Users\me\.agents`; no product code or settings touched.
chrome-devtools/claude-in-chrome browser MCP was not exercised — verification
below is programmatic (server boot state, curl, built source inspection),
per the task's guidance that the full visual walk belongs to TRC-006.

Note on environment: at verification time the tracedeck server (14550) and
Grafana (12300) were already running (started by a prior lane), and the same
Claude Code session used for this QG1 review (`b3c3c162-bbac-...`) was
*itself* live in the tracecap sink with real concurrent subagents (QG1 itself,
plus a concurrently-running QG2 lane and an "evidence" subagent) actively
appending events throughout — used as the real-session test subject for
items 5 and 6 below.

## Item 5 — Live E2E capture <2s: **PASS**

- `curl -s http://127.0.0.1:14550/healthz` → `{"ok":true}`.
- `curl -s http://127.0.0.1:14550/api/sessions` → 35 sessions returned across
  both `sink:"tracecap"` and `sink:"legacy"`, all `"status":"live"`, including
  this review's own session `b3c3c162-bbac-405c-af15-b2216f373725`.
- **Measured live latency** (append in `events.jsonl` → arrival on
  `/api/stream`), isolated from the documented backlog-catchup cost: connected
  with `since=` scoping every currently-live session to its current `lastSeq`
  (mirrors a real client's post-catchup state), waited 6s for any residual
  backlog to drain, then emitted one uniquely-tagged Bash marker command.
  Its `PreToolUse` hook event: sink ts `16:55:13.536770Z` → SSE arrival
  `16:55:13.552Z` = **16ms**. Its `PostToolUse` event: **16ms**. The
  following assistant-line event: **32ms**. This matches the runbook's own
  claimed 14-42ms (`docs/blackboard/tracedeck/phase-3/runbook.md` §5),
  independently reproduced, not just taken on faith.
  - Caveat confirmed by reading `server/src/sse.ts`: `since=` only elides
    backlog for sessions given an explicit cursor — any session on the host
    *without* one gets a full-history replay before the connection reaches
    "live" (buffering flips false only after every session's backlog loop
    completes). On this host (35 sessions, some with 10k+ events) a client
    connecting with a bare/naive `since=` can see multi-second delivery
    bursts that are backlog catch-up, not live latency — I hit this myself
    on a first attempt (~2.2-2.6s deltas) before correcting the test.
  - **Confirmed defect, not just a caveat**: I then read the actual web
    client (`web/src/lib/sse.ts:16`) — `new EventSource("/api/stream")`,
    with **no `since=` query string at all**, ever. And
    `web/src/lib/bootstrap.ts`'s `onFatalError` handler only flips connection
    status to `"error"`; there is no reconnect-with-cursor logic anywhere in
    the app. The server (`sse.ts`, `routes.ts`) never reads the
    `Last-Event-ID` request header either (grepped both files — zero
    matches), even though the browser's native `EventSource` auto-reconnect
    sends it automatically and `sse-protocol.md`'s own comment implies it
    was meant to be read. Net effect: **every** dashboard tab load, page
    refresh, and native EventSource reconnect (network blip, laptop sleep,
    etc.) replays the full history of **every session on the host**, not
    just the one the user is looking at — with no way to opt out from the
    client today. This is the real, as-shipped behavior a user hits, not a
    synthetic edge case; it directly contradicts the "tens of ms" headline
    for the common case of "I refreshed the tab." Recommend routing this
    back as a fix-before-ship finding even though it doesn't change today's
    literal item-5 PASS (the per-event latency once live is genuinely fast,
    exactly as scoped by this checklist item's instructions).
- Web dev server: was not running at review start; started fresh via
  `pnpm dev` (Vite) in `apps/tracedeck/web`, matching runbook §1's documented
  boot exactly (`VITE v8.1.3 ready in 493ms`, bound to `14551`). Confirmed:
  `curl http://localhost:14551/` → 200, serves the SPA shell with Vite
  HMR/React-refresh injected; `curl http://localhost:14551/api/sessions` →
  200, proxies through to the server correctly (`vite.config.ts`'s
  `server.proxy["/api"]` target, env-driven per `env-ssot.md`).
  - One friction point: the dev server binds to `localhost` (IPv6 `[::1]`
    first on this host) — `curl http://127.0.0.1:14551` fails (connection
    refused) while `curl http://localhost:14551` succeeds. Not a tracedeck
    bug (Vite default), but worth a one-line runbook note since the doc's
    own health-check examples elsewhere use explicit `127.0.0.1`.

## Item 6 — Subagent lanes render real nested session: **PASS**

Verified the full data path end-to-end using this review's own live session,
which had real concurrent subagent lineage at verification time (not a
synthetic fixture):

- Raw hook envelope (`raw.agent_id`, `raw.agent_type`) confirmed populated:
  `"agent_id":"atrc5-qg1-5bb303ceccd275bb"`, `"atrc5-qg2-85b67d92abaa076d"`,
  `"atrc5-evidence-5b243c28632de838"` — three distinct concurrently-active
  subagents in one session.
- `/api/stream` DashEvent shape confirmed carrying lineage fields directly:
  `"agent":{"id":"atrc5-qg2-...","depth":1,"parentToolUseId":null}` on live
  events (both `kind:"hook"` and `kind:"line"`), i.e. `agent.depth>0` and
  `agent.id` set, flowing through the wire protocol exactly as the checklist
  item requires.
- Built web code consumes it, read directly (not inferred):
  - `web/src/stores/sessionStore.ts:173` — `if (evt.agent.depth > 0 &&
    evt.agent.id) { agentListFor(evt.agent.id).push(evt); }` routes events
    into a per-agent-id map.
  - `sessionStore.ts` `ingestTaskCard` sets `depth: existing?.depth ??
    evt.agent.depth + 1` and stamps `card.agentId` from
    `evt.agent.parentToolUseId` lineage.
  - `web/src/components/AgentLanes/AgentLanes.tsx` renders `<DepthChip
    depth={card.depth} />` and opens `AgentLanesBody` keyed on
    `card.agentId`, reading `s.agentEvents.get(agentId)`.
- Additionally, `server/test/fixtures/legacy/` ships three real legacy
  sessions with subagent sidechains (`agent_id` present) for deterministic
  test coverage, independent of live-host data.
- Not exercised: actual pixel rendering in a browser (no browser MCP driven
  this session) — the data contract and component wiring are verified from
  source and live wire data, not just planned/described.

## Item 8 — iframe embed: **PASS**

- `curl http://127.0.0.1:12300/api/dashboards/uid/tracedeck-traces` → 200,
  body `"createdBy":"Anonymous"` confirming anonymous access works (no auth
  wall).
- `curl http://127.0.0.1:12300/api/dashboards/uid/tracedeck-metrics` → 200,
  same anonymous posture.
- `web/src/routes/GrafanaPage.tsx` builds both iframe `src` URLs from
  `import.meta.env.VITE_GRAFANA_PORT` / `VITE_GRAFANA_DASH_{METRICS,TRACES}_UID`
  (build-time injected from `.env` via `vite.config.ts`'s `define`, per
  `env-ssot.md`) — `http://localhost:12300/d/tracedeck-metrics?kiosk` and
  `.../d/tracedeck-traces?kiosk`, matching the UIDs confirmed live above.
  Route wiring confirmed in `App.tsx`: `<Route path="/grafana"
  element={<GrafanaPage />} />`.
- Went one step further than the checklist asked: fetched the actual
  dashboard page headers (`curl -I http://127.0.0.1:12300/d/tracedeck-traces?kiosk`)
  to check for `X-Frame-Options` — **absent**, confirming Grafana is
  configured to allow framing (not just that the JSON API responds; a
  default Grafana install sends `X-Frame-Options: deny` and the iframe would
  render blank despite a 200 on the API).

## Item 12 — Docs usable (runbook.md): **PASS, with two small gaps flagged**

Read `docs/blackboard/tracedeck/phase-3/runbook.md` and cross-checked every
command against the actual repo:

- All six root `package.json` scripts it references exist verbatim:
  `dev` → `node scripts/dev.mjs`, `check` (5-step gate), `build`, `start`,
  `grafana:up`/`grafana:down` (`docker compose -f grafana/docker-compose.yml`).
- `scripts/dev.mjs` matches its own description exactly: a ~15-line
  `child_process.spawn` wrapper for `server`+`web` dev, SIGINT/SIGTERM
  propagated, no extra dependency.
- Health-check block (§3) reproduced live: `/healthz` → `{"ok":true}`,
  `/api/sessions` → populated, Grafana `/api/health` → `{"database":"ok",
  "version":"13.0.1",...}`, `docker ps --filter name=tracedeck` → container
  `Up ... (healthy)`.
- §4's `pnpm check` gate was independently corroborated: while writing this
  verdict, a concurrently-running lane's own `pnpm check` invocation showed
  up live in the traced session I was inspecting — exit 0, "Test Files 4
  passed (4)", "Tests 25 passed (25)", web `vite build` succeeded.
- §5's latency claim independently reproduced (see item 5).
- §7's flagged gap (prod static serving not wired into `server/src/index.ts`)
  is accurately self-disclosed, not glossed over — confirmed still true by
  the file's own comment, not just taken on faith from the doc.
- Two things a fresh developer would trip on that the doc doesn't call out:
  1. The Vite dev server binds to `localhost`/`::1`, not `127.0.0.1` — every
     other example in the doc uses explicit `127.0.0.1`, so a reader who
     copy-pastes that habit to the web port will get a false "connection
     refused" and may think the server didn't start.
  2. §5's "scope `since` per session to avoid a large full-history replay"
     advice is only half the story: scoping *your own* session's cursor
     doesn't avoid the replay cost from *other* sessions on the host that
     you didn't also scope (confirmed by reading `sse.ts`'s backlog loop,
     and reproduced live). A real dashboard client would need to scope
     every session it knows about, not just the one it's watching, to reach
     "live" quickly on a busy host.

Neither gap blocks a fresh developer from starting the stack — both are
"you'll be briefly confused for a minute" not "you're stuck" — so item 12 is
a PASS with these two documentation deltas flagged for the runbook owner.

## Product judgment

Yes — a serious agent-developer would adopt this to watch Claude Code
sessions live. The core value proposition holds up under real, adversarial-ish
conditions (a busy host with 35 concurrent traced sessions, this review's own
session actively spawning concurrent subagents while being inspected): live
tool-call visibility lands in 16-32ms, subagent lineage is real (not just
schema-shaped) and wired all the way to the rendering layer, and the Grafana
embed is genuinely open (anonymous, unframed) rather than a demo-only iframe
that'll break on first real use.

Two things worth carrying forward, one of which I'd push to fix before this
ships beyond the current dev/demo posture:

1. **Confirmed, not speculative**: the web client never sends `since=` and
   never resumes on reconnect (see item 5 above) — every tab load/refresh on
   a busy host replays every session's full history before going live. On
   today's host (35 sessions) that's already a noticeable, real cost, and it
   scales with host activity, i.e. it gets worse exactly as adoption grows.
   This is the single finding from this review most likely to sour a real
   user's first impression ("why did my dashboard freeze for several seconds
   on refresh") despite the live-path itself being excellent. I'd flag this
   for a fix before calling V1 done, even though it doesn't fail the letter
   of item 5 as scoped.
2. Production static-file serving is still unwired (§7's self-disclosed gap)
   — fine for local dev, a real blocker before anyone runs this outside a
   dev loop.
