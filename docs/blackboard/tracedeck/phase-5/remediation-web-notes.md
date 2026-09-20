# remediation-web-notes.md — TRC-005 remediation, web/ only

Author: Remediation Frontend Engineer. Date 2026-07-07. Scope: `apps/tracedeck/web/**` only. No server/, grafana/, platform/, or settings.json touched.

**Scope note:** this task originally covered two gaps (Artifacts tab + stream scoping). Partway through, the orchestrator expedited: Gap 2 (stream scoping) was reclassified POST-V1 and explicitly dropped ("the server's MAX_EVENTS bound already made refresh survivable; full scoping is polish"). Gap 2 was fully implemented and verified working (client-side `since=` scoping, confirmed via chrome MCP against the real server — zero `/api/stream` requests on the session list, and a correctly-scoped `since=` request pinning every other known session when opening one) before being reverted to keep the shipped diff minimal, per that direction. Only Gap 1 ships from this task.

## Gap 1 — Artifacts tab (ux-plan.md (c).3, ArtifactsBrowser) — SHIPPED

**Implemented, verified against a real session with real artifacts.**

New files:
- `web/src/lib/artifacts.ts` — `parseManifestArtifacts(manifest)` reads a manifest body's `artifacts` map (legacy sink shape: `Record<"artifacts/<relpath>", {sha256, bytes, kind, captured_at}>`, confirmed against `C:\Users\me\.claude-traces\1b0a5c72-6a22-4d88-80a1-1bcf752c0026\manifest.json`); `artifactUrl()` builds the existing `GET /api/sessions/:id/artifacts/*` URL; `previewKindOf()` picks image/text/binary by extension (no Content-Type is set by the server route, confirmed by reading `routes.ts`'s `c.body(body)` passthrough, so the client can't trust a header that isn't sent); `formatBytes()`.
- `web/src/lib/useSessionArtifacts.ts` — hook + module-level cache, one `GET /api/sessions/:id/manifest?sink=` fetch per session.

Modified: `web/src/components/Inspector/Inspector.tsx` — added `"artifacts"` to the `Tab` union, appended to `availableTabs` only when the session's manifest has ≥1 artifact (matches the instruction: "show only when artifacts exist"), added `ArtifactsTab` (list: filename + size) and `ArtifactPreview` (image inline via `<img>`, text inline via `<pre>` capped at 20,000 chars with a "download for full content" note, binary → download-only) plus a "Download" link on every entry.

**Real-data finding that changed the design from ux-plan.md's literal wording:** ux-plan.md (c).3 says the tab shows "only when the tool's response references a captured file" (implying per-tool-call correlation). Real capture data (`C:\Users\me\.claude-traces\*\manifest.json` across 8 sessions with artifacts) shows artifacts are session-level (history-slice, plans, subagent-meta, tool-result), not referenced by any structured field in a specific tool_response — the one exception found (a `tool-result` artifact filename appearing inside a truncation notice in one `PostToolUse.tool_response`) is a fragile string-match, not a real contract. The tab is gated on the session having any artifacts at all, not on the selected row referencing one — a real, evidence-based deviation from the literal ux-plan wording, not an oversight.

**Server-side gap this surfaces (not fixed, server/ off-limits):** `sse-protocol.md` §6 self-discloses tracecap's artifacts dir is "not yet wired." Verified directly: zero of the 6 live tracecap sessions on this host have an `artifacts/` directory, and their manifests carry a `files[]` array (different shape, `raw/...` paths) with no `artifacts` key at all. `parseManifestArtifacts` correctly returns `[]` for these, so the tab stays hidden for every tracecap session today (verified in-browser — session `tracecap:68ac3570-...` shows only Payload/Raw). This is a pre-existing, already-documented server-side gap, not something introduced or masked by this change.

Verified in a real running browser (chrome MCP) against session `legacy:1b0a5c72-6a22-4d88-80a1-1bcf752c0026`: Artifacts tab appears, lists `history.slice.jsonl` (1.5 KB, matching manifest's `bytes:1492`), clicking it renders the JSONL inline as text and offers a working Download link (`GET /api/sessions/.../artifacts/history.slice.jsonl?sink=legacy` → 200). Re-verified again after the Gap 2 revert (below) — unaffected, still renders correctly, no console errors.

## Gap 2 — Stream scoping — IMPLEMENTED, VERIFIED, THEN DROPPED (POST-V1 per orchestrator)

Not part of the shipped diff. Recorded here for whoever picks this up post-V1.

Root cause (confirmed by reading `server/src/sse.ts` before touching anything): `web/src/lib/bootstrap.ts` opened an unscoped `EventSource("/api/stream")` on every app load, with no `since=` ever. The server iterates every session in its registry per connection and full-replays any session not named in `since=` — so every app load/refresh replayed all ~35 sessions' full history.

The fix that was built and verified (then reverted): `connectSse()` took an optional `since` string; a new `sessionsApi.ts` fetched `GET /api/sessions` (REST companion, same shape as the SSE `session-list` payload); a new `sessionStream.ts` built a `since=` list pinning every *other* known session at its current `lastSeq` while omitting the viewed session (full replay for it only), and opened one scoped connection per `SessionPage` mount; `bootstrap.ts` stopped opening `/api/stream` at all, only probing `GET /api/sessions` once; `SessionList.tsx` polled `GET /api/sessions` every 4s instead of holding the firehose.

**Verified live** before revert (chrome MCP against the real server on 14550, ~35 real sessions on host): SessionList page, across two full reloads, showed zero `/api/stream` requests — only `GET /api/sessions`. Navigating to a session page fired exactly one `/api/stream?since=...` request whose `since=` value was a comma-separated `sink:sessionId:seq` list covering every other known session (7 tracecap + ~28 legacy) pinned at its exact current `lastSeq`, with the viewed session correctly absent (full replay). This eliminated the backlog-replay cost that was QG1's actual complaint.

**Residual gap that would remain even if this ships:** the server still broadcasts every live `event`/`marker` frame to every open connection regardless of `since=` (`sse.ts`'s `registry.on("event", ...)` has no `sessions=` allow-list) — full wire-level isolation to one session needs a small server-side change, not achievable client-side.

**Reverted:** `web/src/lib/sse.ts`, `web/src/lib/bootstrap.ts`, `web/src/components/SessionList/SessionList.tsx`, and `web/src/routes/SessionPage.tsx` are all back to their original pre-task content; the two Gap-2-only files (`web/src/lib/sessionsApi.ts`, `web/src/lib/sessionStream.ts`) were deleted. Confirmed clean typecheck/build/lint and Gap 1 still working after the revert.

## Verification run (final, Gap 1 only)

- `pnpm --filter web typecheck` — clean (`tsc -b --noEmit`, no errors).
- `pnpm --filter web build` — clean (`tsc -b && vite build`, 192 modules, no errors).
- `pnpm --filter web lint` — clean except one pre-existing, unrelated warning in `components/shared/Lane.tsx` (React Compiler skipping memoization for TanStack Virtual — present before this change, not touched).
- Live-browser verification (not just build/typecheck) done via chrome MCP against the real running server (14550) and dev server (14551): Artifacts tab renders and previews correctly for a real session with artifacts, and correctly stays hidden for a real tracecap session with none. No console errors.
