# remediation-web-notes.md — TRC-005 remediation, web/ only

Author: Remediation Frontend Engineer. Date 2026-07-07. Scope: `apps/tracedeck/web/**` only, per the two gaps QG1 (scope-risk-audit.md item 12, qg1-verdict.md item 5) surfaced. No server/, grafana/, platform/, or settings.json touched.

## Gap 1 — Artifacts tab (ux-plan.md (c).3, ArtifactsBrowser)

**Implemented, verified against a real session with real artifacts.**

New files:
- `web/src/lib/artifacts.ts` — `parseManifestArtifacts(manifest)` reads a manifest body's `artifacts` map (legacy sink shape: `Record<"artifacts/<relpath>", {sha256, bytes, kind, captured_at}>`, confirmed against `C:\Users\me\.claude-traces\1b0a5c72-6a22-4d88-80a1-1bcf752c0026\manifest.json`); `artifactUrl()` builds the existing `GET /api/sessions/:id/artifacts/*` URL; `previewKindOf()` picks image/text/binary by extension (no Content-Type is set by the server route, confirmed by reading `routes.ts`'s `c.body(body)` passthrough, so the client can't trust a header that isn't sent); `formatBytes()`.
- `web/src/lib/useSessionArtifacts.ts` — hook + module-level cache, one `GET /api/sessions/:id/manifest?sink=` fetch per session.

Modified: `web/src/components/Inspector/Inspector.tsx` — added `"artifacts"` to the `Tab` union, appended to `availableTabs` only when the session's manifest has ≥1 artifact (matches your instruction: "show only when artifacts exist"), added `ArtifactsTab` (list: filename + size) and `ArtifactPreview` (image inline via `<img>`, text inline via `<pre>` capped at 20,000 chars with a "download for full content" note, binary → download-only) plus a "Download" link on every entry.

**Real-data finding that changed the design from ux-plan.md's literal wording:** ux-plan.md (c).3 says the tab shows "only when the tool's response references a captured file" (implying per-tool-call correlation). I read real capture data (`C:\Users\me\.claude-traces\*\manifest.json` across 8 sessions with artifacts) and found artifacts are session-level (history-slice, plans, subagent-meta, tool-result), not referenced by any structured field in a specific tool_response — the one exception I found (a `tool-result` artifact filename appearing inside a truncation notice in one `PostToolUse.tool_response`) is a fragile string-match, not a real contract. Your task message's own framing ("when a session/event has captured artifacts") already matched the session-level reality, so I built it that way: the tab is gated on the session having any artifacts at all, not on the selected row referencing one. Documented here since it's a real, evidence-based deviation from the literal ux-plan wording, not an oversight.

**Server-side gap this surfaces (not fixed, server/ off-limits):** `sse-protocol.md` §6 self-discloses tracecap's artifacts dir is "not yet wired." Verified directly: zero of the 6 live tracecap sessions on this host have an `artifacts/` directory, and their manifests carry a `files[]` array (different shape, `raw/...` paths) with no `artifacts` key at all. `parseManifestArtifacts` correctly returns `[]` for these, so the tab stays hidden for every tracecap session today (verified in-browser — session `tracecap:68ac3570-...` shows only Payload/Raw). This is a pre-existing, already-documented server-side gap, not something introduced or masked by this change.

Verified in a real running browser (chrome MCP) against session `legacy:1b0a5c72-6a22-4d88-80a1-1bcf752c0026`: Artifacts tab appears, lists `history.slice.jsonl` (1.5 KB, matching manifest's `bytes:1492`), clicking it renders the JSONL inline as text and offers a working Download link (`GET /api/sessions/.../artifacts/history.slice.jsonl?sink=legacy` → 200).

## Gap 2 — Stream scoping (QG1's top finding)

**Backlog-replay cost fixed entirely client-side, using the existing `since=` contract. Full wire-level session isolation is NOT achievable client-side — flagged below, no server change made.**

Root cause (confirmed by reading `server/src/sse.ts` before touching anything): the old `web/src/lib/sse.ts` opened `new EventSource("/api/stream")` with no `since=` ever, from `App.tsx`'s bootstrap, on every page load. The server iterates every session in its registry per connection and full-replays any session not named in `since=` — so every app load/refresh replayed all ~35 sessions' full history.

Changes, all client-side, no server edits:
- `web/src/lib/sse.ts` — `connectSse()` now takes an optional `since` string, appended as `?since=`.
- New `web/src/lib/sessionsApi.ts` — `fetchSessionSummaries()`, the REST companion (`GET /api/sessions`, same shape as the SSE `session-list` payload per sse-protocol.md §6).
- New `web/src/lib/sessionStream.ts` — `buildScopedSince(sessions, viewedSink, viewedSessionId)` builds a `since=` list pinning every *other* known session at its current `lastSeq` (so the server's backlog loop returns zero backlog for them) while omitting the viewed session (so it gets a full replay of its own history — the point of opening a session view). `useScopedSessionStream(sessionKey, enabled)` fetches the session list, builds that `since=`, and opens one scoped connection for the component's lifetime.
- `web/src/routes/SessionPage.tsx` — calls `useScopedSessionStream`, owning the one connection for whichever session is being viewed; closed on unmount/navigation.
- `web/src/lib/bootstrap.ts` — no longer opens `/api/stream` at all. Only probes `GET /api/sessions` once to set connection status and seed the initial list.
- `web/src/components/SessionList/SessionList.tsx` — polls `GET /api/sessions` every 4s for live badges while mounted; does not hold any SSE connection. Guarded off when `VITE_USE_MOCK=true` (exported `USE_MOCK` from `bootstrap.ts`, reused rather than re-derived) so it doesn't fight the mock stream's own `sessionListStore` state.

**Verified live** (chrome MCP against the real server on 14550 + this dev server on 14551, ~35 real sessions on host):
- SessionList page, across two full reloads: zero requests to `/api/stream` in the network log — only `GET /api/sessions` (confirms the list no longer holds the firehose).
- Navigating to `/session/legacy:1b0a5c72-...`: exactly one `/api/stream?since=...` request fired, and its `since=` value is a comma-separated `sink:sessionId:seq` list covering every other known session (7 tracecap + ~28 legacy) pinned at their exact current `lastSeq` — the viewed session is correctly *absent* from that list (full replay). Confirmed the session's own event lane renders its full history immediately.

**Residual gap — needs a server change, not made (per instructions, server/ is off-limits):** the fix above eliminates the *backlog-replay* cost (the actual QG1 complaint: "why did my dashboard freeze for several seconds on refresh"). It does **not** achieve full wire-level isolation to one session: `sse.ts` broadcasts every live `event`/`marker` frame from `registry.on("event", ...)` to every open connection regardless of `since=` — there is no server-side `sessions=` allow-list to suppress *other* sessions' live frames once a connection is past catch-up. A connection scoped to view session X will, after backlog, still receive session Y/Z/...'s ongoing live events over the wire (parsed and routed into their own per-session stores client-side — harmless, just not fully isolated bandwidth-wise). Closing that residual would require adding a `sessions=` filter param to `server/src/sse.ts`'s live-event broadcast path — a server change, which per your instructions I did not make. Flagging it here rather than silently declaring "fully scoped."

## Verification run

- `pnpm --filter web typecheck` — clean (`tsc -b --noEmit`, no errors).
- `pnpm --filter web build` — clean (`tsc -b && vite build`, 194 modules, no errors).
- `pnpm --filter web lint` — clean except one pre-existing, unrelated warning in `components/shared/Lane.tsx` (React Compiler skipping memoization for TanStack Virtual — present before this change, not touched).
- Two `eslint-plugin-react-hooks` `set-state-in-effect` errors were introduced by my first draft (synchronous `setState` at the top of an effect body in `useSessionArtifacts.ts` and `Inspector.tsx`'s `ArtifactPreview`) and fixed by keying result state on the request identity (session key / url) and deriving "loading" during render instead of resetting state imperatively — both now clean.
- Live-browser verification (not just build/typecheck) done via chrome MCP against the real running server (14550) and dev server (14551), as detailed above — network requests and rendered UI inspected directly, not inferred.
