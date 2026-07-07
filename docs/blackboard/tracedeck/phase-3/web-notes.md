# tracedeck web — implementation notes (TRC-003)

Author: web engineer, continuation session. Scope: `apps/tracedeck/web/` only.

## Starting state was not what the handoff described

The handoff said all lane/inspector/timeline components existed and only
`SessionPage` + 4 typecheck errors were missing. Actual state on disk:
only `components/EventLane/Rows.tsx` (row renderers), `components/SessionList/`,
and `components/shared/{Badge,StatusDot,ConnectionBadge}.tsx` existed.
`EventLane` (the virtualized lane container itself), `AgentLanes`, `Inspector`,
`MarkerTimeline`, `ActivityStrip`, and `Waterfall` did not exist. Built all of
them this session, plus `SessionPage`.

## Typecheck fixes (root cause, not the 4 symptom locations in the handoff)

Root cause was one bug in `src/stores/sessionStore.ts`: the return type
annotation used `ReturnType<typeof createStore<SessionState>>` on zustand's
overloaded `createStore` (direct-call overload vs. curried `createStore<T>()`
overload). TypeScript's instantiation-expression resolution picked the wrong
(curried) overload, producing a store type that cascaded into `registry.ts`,
`hooks.ts`, `SessionList.tsx`, and `mockStream.ts` as "Property 'getState'
does not exist" / "RegistryEntry | undefined" errors — none of those files
had a real bug, they were all downstream of the sessionStore return type.

Fixes applied:
- `sessionStore.ts`: return type now `StoreApi<SessionState>` (imported from
  `zustand/vanilla`) instead of the broken `ReturnType<...>` expression.
- `sessionStore.ts`: `SessionStoreApi` type alias was itself wrong — defined
  as `ReturnType<typeof createSessionStore>` (the whole `{store, ingest}`
  factory return), but used elsewhere as if it were just the store. Fixed to
  `StoreApi<SessionState>`.
- `sessionStore.ts` `commit()`: called a bare `set(...)` that was out of
  scope (only valid inside the zustand initializer closure) — real bug, not
  just a type issue. Fixed to `store.setState(...)`.
- `vite.config.ts`: `process` typing fixed via `@types/node` + `"types":
  ["node"]` in `tsconfig.node.json`.

After these four fixes, `pnpm typecheck` was clean except for the missing
`SessionPage` module (expected, since it didn't exist yet).

## New components built

- `components/shared/Lane.tsx` — shared virtualized lane (TanStack Virtual)
  used by both `EventLane` and `AgentLanes`, so the follow/pause/scrub state
  machine and row virtualization aren't duplicated. Individual rows
  (`ToolRow`, `TaskCardRow` in the pre-existing `Rows.tsx`) already read
  their own live status from the store via narrow selectors, so streaming
  never re-renders the whole lane — only the new tail row mounts.
- `components/EventLane/EventLane.tsx` — main lane, depth-0 events only.
- `components/AgentLanes/AgentLanes.tsx` — slide-over for one subagent's own
  lane, keyed by its Task `toolUseId`. `SessionPage` owns a stack of these
  (array of `toolUseId`s) so a sub-subagent's card opens a second panel
  "one level in," not a wider column, matching ux-plan.md (a).
- `components/Inspector/Inspector.tsx` — Payload (react-json-view-lite tree)
  / Raw (verbatim JSON, copy button) / Subagent (opens AgentLanes) tabs,
  shown conditionally per selection kind. Simplification: no shiki
  code/diff rendering inside Payload for V1 (plain JSON tree only).
- `components/MarkerTimeline/MarkerTimeline.tsx` — session start/end,
  SubagentStart/Stop, and `kind:"marker"` records as tick marks; click sets
  `scrubSeq` (forces scrubbing state, per store's existing `setScrubSeq`).
- `components/ActivityStrip/ActivityStrip.tsx` — hand-rolled bar sparkline
  (56 buckets) of event density across main + all subagents, click-to-scrub.
  Simplification: not uPlot (per ux-plan.md (e)) — same click-to-scrub
  contract, smaller surface for V1. uPlot is still a dependency and can
  replace this later without changing the store contract.
- `components/Waterfall/Waterfall.tsx` — swimlanes main-first then subagents
  in spawn order, bars from the store's global `toolPairs` map grouped by
  owning agent, positioned by wall-clock time. Clicking a bar drives
  Inspector via the same `selected` field as lane rows (one selection model).
- `routes/SessionPage.tsx` — composes all of the above, owns the
  Lanes/Timeline toggle and the AgentLanes stack. Wired into `App.tsx`
  (which already had the import — someone had started this).

## Bugs found and fixed in pre-existing code (not part of the 4 listed)

1. **Blank-page infinite render loop** in `components/SessionList/SessionList.tsx`:
   `useSessionListState((s) => Array.from(s.bySessionKey.values()))` allocated
   a new array every call. zustand's `useStore` is built on
   `useSyncExternalStore`, which requires a cached/stable snapshot — a fresh
   array every render trips "Maximum update depth exceeded" and the page
   renders nothing. Fixed by selecting the stable `bySessionKey` Map
   reference and deriving the sorted array via `useMemo`. Audited every
   other `useSessionState`/`useSessionListState` call site in the codebase;
   this was the only instance of the anti-pattern.
2. **Duplicate seed ingestion** in `lib/mockStream.ts`: React 19 StrictMode
   double-invokes effects in dev (mount → cleanup → mount). `App.tsx`'s
   bootstrap effect is async, so both invocations reached `startMockStream()`
   before either's cleanup could prevent it, ingesting the seed batch twice
   into the same module-level session stores — visible as "duplicate key"
   React warnings for every marker/text/thinking/attachment/system row
   (Task/tool rows already had their own `seenToolUseIds` dedup guard in
   `lib/laneItems.ts`, so those didn't show the symptom). Fixed with a
   module-level `started` idempotency guard.
3. **`vite.config.ts` env loading**: `loadEnv(mode, process.cwd(), "")` read
   from this package's own directory, not `apps/tracedeck/.env` (the actual
   SSoT, one level up) — it only booted on the right port by coincidence
   (hardcoded fallback matched the `.env` value). Fixed via an `ENV_DIR`
   constant (`path.resolve(process.cwd(), "..")`) passed to both the manual
   `loadEnv` call and the returned config's `envDir`.

## Verification

- `pnpm typecheck` — clean.
- `pnpm lint` — clean (one informational warning: TanStack Virtual's
  `useVirtualizer` is flagged by the React Compiler as unable to memoize
  safely; this is a known library-compatibility note, not a lint error, and
  not something a code change here resolves).
- `pnpm build` — clean, `dist/` produced.
- `pnpm dev` — boots on port 14551 (from `apps/tracedeck/.env`
  `TRACEDECK_WEB_PORT`), confirmed after the envDir fix.

## Render proof

A real tracedeck-server was already running and reachable on port 14550
during this session (someone else's work, not started by me) — the app
correctly detected it and used live SSE data (`connectionStatus: "live
server"`) instead of the mock stream, which is itself a proof that the real
integration path (`lib/sse.ts`, not just `lib/mockStream.ts`) works: session
list populated with ~25 real historical sessions, `EventLane` rendered rows
correctly, clicking a tool row drove Inspector's Payload/Raw tabs correctly,
`MarkerTimeline` and `ActivityStrip` rendered and the pause/"Jump to live"
pill appeared on scroll, `Waterfall` (Timeline toggle) rendered a MAIN
swimlane with positioned bars. Zero console errors throughout.

None of the live sessions sampled had `Task`-tool subagent spawns visible in
the replayed window (this codebase's own live sessions use a differently-
named custom "Agent" tool, not the literal Anthropic `Task` tool the schema
keys off), so subagent nesting specifically was proven against the mock
stream instead, per the original task instructions:

- Temporarily overrode `TRACEDECK_SERVER_PORT` via a throwaway
  `apps/tracedeck/.env.local` (not committed, deleted immediately after) to
  point the dev proxy at an unreachable port, forcing the mock-stream
  fallback deterministically without touching the other engineer's running
  server.
- Confirmed with the mock stream: main lane shows `SessionStart` → `READ`
  tool row → `THINKING` block → two Task cards (`EXPLORE D1`,
  `GENERAL-PURPOSE D1`) → `SubagentStop` markers → assistant text →
  attachment row, all exactly once (idempotency fix confirmed — no
  duplicate-key warnings).
- Clicked the `EXPLORE D1` card: `AgentLanes` slide-over opened showing that
  agent's own lane (user message, `GREP` tool row) **containing a nested
  Task card `GENERAL-PURPOSE D2`** — the sub-subagent. Clicked that card:
  a second slide-over opened with a "←" back arrow and its own lane content
  (Cross-check Waterfall precedent user message, `THINKING`, `WEBFETCH` tool
  row) — a thread inside a thread, exactly per ux-plan.md (a)'s "not a wider
  column" requirement.
- Clicked "← back": correctly returned to the D1 panel with prior selection
  state intact.
- Restored the real `vite.config.ts` behavior afterward (deleted
  `.env.local`, restarted dev server, reconfirmed it reconnects to the real
  live server with zero console errors).

## Residual gaps / follow-ups

- `Inspector`'s Payload tab does not lazy-load shiki for code/diff string
  values (ux-plan.md (c).1) — plain JSON tree only for V1.
- `ActivityStrip` is a hand-rolled bar sparkline, not uPlot — functionally
  equivalent (click-to-scrub) but not the exact widget named in the plan.
- `Inspector`'s Artifacts tab (ux-plan.md (c).3) is not implemented — no
  artifacts-browsing UI yet; nothing in the current DashEvent samples
  exercises it, and the real REST endpoint (`GET
  /api/sessions/:id/artifacts/*`) isn't consumed anywhere in this package
  yet either.
- `SessionList`'s "Agents" column reads a non-reactive snapshot
  (`entry.store.getState().agentEvents.size`) rather than subscribing, so it
  only updates when `sessionListStore` itself changes (e.g. a new
  `lastSeq`) — it is not wrong, just not the most responsive it could be.
  Left as-is since fixing it is a larger reactivity change outside this
  session's assigned scope.
- Live server integration (`lib/sse.ts`) was exercised opportunistically
  (another process happened to be running one) rather than deliberately
  spun up by this session — worth a dedicated integration test pass once
  the tracedeck-server work is further along.
