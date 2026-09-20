# sse-protocol.md — tracedeck wire protocol v1

Author: TRC-002 Stream Contract Architect. Date 2026-07-06. Status: proposed (Phase 3 implements, does not deviate without a new ADR). Depends on `adapter-schema.md` (DashEvent) in this same directory, and aligns with `ADR-capture-port.md` §3 (offset-ownership ruling, already signed by the Capture Architect).

Single multiplexed endpoint, per plan and per the HTTP/1.1 6-connection-per-origin ceiling that motivated it (research-memo.md §5, §9).

## 0. Version

Protocol version **v1**. Carried as `?v=1` on the endpoint (default, may be omitted in v1; required once a v2 exists) and echoed on every SSE `event: session-list` payload as `{protocolV: 1, ...}` so a client can detect a server upgrade without a version negotiation handshake — no present need for anything heavier.

## 1. Endpoint

```
GET /api/stream?since=<sessionId:seq,...>
```

- One TCP/HTTP connection, one `EventSource`, all live sessions multiplexed over it.
- `since` (optional): comma-separated `sessionId:seq` pairs, one per session the client already has state for (e.g. from a previous connection's `Last-Event-ID`, or from a client-side cache). Absent or partial `since` is valid — any session not named starts from catch-up-from-zero (full replay) per §3.
- Standard `EventSource` reconnect also works without `since` at all: the browser's own `Last-Event-ID` header is honored first (see §2); `since` is the *manual* / first-connect equivalent for a client that wants to specify multiple sessions' cursors explicitly (`EventSource` only ever sends one `Last-Event-ID`, whichever the last received `id:` was — insufficient when N sessions are multiplexed on one connection, hence `since` as the explicit multi-session form).

## 2. SSE `id:` field format — Last-Event-ID

```
<sink>:<sessionId>:<seq>
```

for a normal event, and

```
<sink>:<sessionId>:stream:<lineNo>
```

for a `kind:"stream"` event (tracecap Plane 2 only — see adapter-schema.md §2b).

**Why `sink` is part of the id, not just `sessionId:seq` as originally sketched:** ADR-hook-migration's dual-run window (plan §"Hook migration") means, during migration, tracecap and legacy trace-capture can **both** observe the same live `session_id` concurrently, each with its **own independent `seq` counter**. `legacy:dd5c43dc-...:1978` and `tracecap:dd5c43dc-...:1978` are two different, unrelated events if that ever coincides numerically — a bare `sessionId:seq` id would silently collide. Prefixing `sink` costs nothing and removes an entire class of dual-capture-window bugs at the protocol level, consistent with the plan's explicit dual-capture risk callout (plan "Execution notes": *"dual-capture window doubles hook spawns (bounded)"* — this closes the adjacent id-collision risk the plan didn't call out).

The browser's native `Last-Event-ID` reconnect header carries whichever `id:` was last received across the *whole* multiplexed connection — on reconnect the server treats that single id as "at least resume this one session from here," and additionally re-sends `session-list` so the client can supply a full `since` map for every other session it cares about (see §6, reconnect after server restart).

## 3. Catch-up / replay semantics

On new connection (or reconnect), per session named in `since` (or implied by `Last-Event-ID`):

1. Server opens the session's sink file(s) read-only at its **own** cursor (never `.offsets.json` — see §4).
2. **Legacy sink:** replay is a merge-sort of `events.jsonl` + `control.jsonl` by embedded `seq`, filtered to `seq > since.seq`, streamed as `event: event` (DashEvent) frames in ascending `seq` order. This merge-sort is required, not optional — adapter-schema.md §0 finding 2 confirms `seq` is session-global across both files; iterating either file alone in physical line order does not reconstruct session-true order once both files are considered together.
3. **tracecap sink:** replay tails `events.jsonl` alone (Plane 1) from byte offset `since.seq`'s corresponding position — tracecap's own `seq` is already global within its single file, no merge needed. `eventstream.jsonl` (Plane 2, `kind:"stream"`), if present, replays separately using the `stream:<lineNo>` sub-namespace from §2, independent of the Plane-1 replay cursor.
4. After catch-up drains (server has replayed every buffered line up to current file EOF for that session), the server transitions that session to **live** mode: the same per-file tailer (chokidar `change` → offset read) that produced the catch-up frames keeps running and now emits new frames as they're appended, with no protocol-visible seam between "replayed" and "live" — a client cannot tell which regime a given frame came from, by design (avoids a redundant `replaying: true` field with no present consumer).
5. A session named in `since` that no longer exists (directory deleted) gets one `event: event` frame with `kind:"marker"`, `event:"session-deleted"` (a tracedeck-synthesized marker, not from either sink's own vocabulary — flagged in `raw` as `{"synthesized":true}` so it's never confused with a real captured line), then no further frames for that session.

## 4. Offset ownership (binding — matches ADR-capture-port.md §3)

tracedeck's server **never** writes `.offsets.json` and **never** opens either sink's append-target file for write. It holds its own read cursor per `(sink, sessionId, file)` in server process memory; if a persisted resume-after-restart checkpoint is ever added (no present need — not built in v1), it goes in a file tracedeck exclusively owns (e.g. `<session_dir>/.tracedeck-cursor.json` for tracecap sessions), never `.offsets.json`. This mirrors the Capture Architect's ruling verbatim and closes unknowns.md #7 the same way ADR-capture-port.md already does — restated here because the SSE contract is the component that must actually honor it, not just agree with it.

## 5. Named SSE event types

| `event:` name | Payload | When |
|---|---|---|
| `session-list` | `{protocolV:1, sessions:[{sink, sessionId, status:"live"\|"ended", lastSeq, cwd, startedAt}]}` | Once, immediately on connect (before any `event`/`marker` frames); again whenever a session starts or ends |
| `event` | one `DashEvent` (adapter-schema.md) | Every hook/line/marker/stream record, replayed or live, per §3 |
| `marker` | a `DashEvent` with `kind:"marker"` | Same wire shape as `event` — this is a **filtering convenience name**, not a different payload shape; a client that only cares about markers (e.g. a compaction/rewrite timeline widget) can subscribe to just this SSE event name instead of filtering every `event` frame client-side. Real markers (`reconcile`, tracecap's rewrite-detection marker) and the synthesized `session-deleted` marker (§3.5) both arrive this way. |
| `manifest` | `{sink, sessionId, seq}` — **not** the manifest body | Whenever the session's manifest file changes (tracecap: after a poacher sweep; legacy: none today — legacy has no live manifest updates, this event type is tracecap-only in practice but kept sink-generic in the schema for symmetry). Tells the client to `GET /api/sessions/:id/manifest` (§6) if it wants the full body — kept a thin pointer, not a duplicate payload, since the REST endpoint is the source of truth and pushing the whole manifest on every change would re-send a large, mostly-unchanged JSON blob for a field that in practice only grows an offsets table. |
| `heartbeat` | `{ts}` | Every 15s, no data — keeps the connection alive through proxies/idle timeouts and gives the client a liveness signal independent of session activity |

`id:` is set on every `event`/`marker`/`manifest` frame (format per §2); `session-list` and `heartbeat` carry no `id:` (they are not per-session-sequenced, replaying them on reconnect would be meaningless).

## 6. REST companions

| Route | Purpose | Notes |
|---|---|---|
| `GET /api/sessions` | List all known sessions, both sinks | Same shape as the `session-list` SSE payload's `sessions[]`; this is the cold-load / no-JS-yet equivalent |
| `GET /api/sessions/:id/manifest` | Full manifest body | **Corrected 2026-07-07 (Phase-2 Overseer, non-blocking fix):** the two sinks' manifests are NOT structurally similar — tracecap: `manifest.json` verbatim, shape `{v, session_id, claude_code_version, entrypoint, pid, captured_at, session_end_reason, cwd, counts, files, errors}` (per `poacher.py`'s `sweep()`), no `sources` map, no `seq`. Legacy: `manifest.json` verbatim, its own distinct shape (`schema_version`, `seq` high-water mark, `sources` map with per-source lineage — confirmed against a real session's manifest). Clients must not assume the two bodies are interchangeable in shape; this route is a passthrough of whichever sink's file exists, not a normalized view. 404 if `:id` unknown to either sink. |
| `GET /api/sessions/:id/artifacts/*` | Artifact file passthrough (legacy: `artifacts/`; tracecap: its own artifacts dir once wired) | **Path-traversal guard, binding:** resolve the requested path against the session's artifacts root with `path.resolve`, then reject (`403`) unless the resolved absolute path still starts with the artifacts root + path separator. Never string-match on `..` alone (insufficient on Windows — `%2e%2e`, mixed separators, and 8.3 short names all bypass a naive substring check); resolve-then-prefix-check is the only sufficient guard. |
| `GET /api/sessions/:id/raw?seq=` | Fetch one raw record by its native `seq` (not `sessionId:seq` — `:id` already scopes it) | For "view raw JSON" in the Inspector without re-deriving it from a buffered `DashEvent`; reads directly from the sink file(s) at the point the DashEvent's `source` (or, for `kind:"hook"`, a small in-memory seq→byte-offset index the tailer already maintains for catch-up) indicates. 404 if `seq` was never seen by this server's tailer for that session. |

All routes bind `127.0.0.1` only (Security Reviewer's domain in Phase 4, but stated here since it constrains the transport: no CORS relaxation needed, no auth layer required for v1, consistent with the plan's localhost-only posture for verbatim-trace sensitivity).

## 7. Session-appears-mid-stream

A new session directory appearing under either sink root (fresh `SessionStart`) is detected by the server's own top-level chokidar watch on both sink roots (shallow — per-session dirs, per plan §"Server" bullet, avoiding a deep-tree watch that would be a Windows dir-lock foot-gun). On detection: server begins a new per-session tailer at offset 0 for that session (no catch-up needed — it's new), and immediately emits an updated `session-list` frame so already-connected clients discover it without reconnecting. No separate "session-created" event type — `session-list` already carries a full sessions array and is push-driven on any membership change, which is the plan's existing name for this concept; adding a second event type for the same information would be a speculative field/type this system doesn't need.
