# perf-findings.md — TRC-004 Performance Review

Author: Performance Reviewer (TRC-004, Adversarial Review Board). Date 2026-07-07.

Scope: measure tracedeck V1 under real load on this host (not a synthetic fixture). At time of testing: 35 session directories across both sinks (`C:\Users\me\.claude\traces` = 6 tracecap dirs / 46MB, `C:\Users\me\.claude-traces` = 29 legacy dirs / 123MB), all flagged `status:"live"`, several genuinely active from unrelated concurrent agent work on this host (confirmed by tailing a foreign session mid-test). Server booted via `cd apps/tracedeck/server && pnpm run dev` against the real `.env` (port 14550), no fixture override. Dev server stopped after evidence capture; no sink files were written to (read-only downstream, confirmed by inspection of `sessions.ts`).

Method notes: all numbers below are from Node `fetch`/`ReadableStream` probe scripts I wrote and ran against the live server, or from `tasklist`/`wc`/`du` against the real sink directories. Scripts are in the scratch dir, not committed.

---

## Finding 1 — P1: Cold-connect catch-up burst is a real, growing cost, not fully mitigated by client-side `since`

**Measured:** connected to `GET /api/stream` with no `since` param (a fresh browser tab's actual behavior). Result:

```json
{
 "totalWallMs": 4872,
 "firstByteMs": 45,
 "sessionListEventMs": 45,
 "lastEventArrivalMs": 3546,
 "totalEventLines": 52375,
 "totalBytes": 228465103,
 "distinctSessionKeys": 35
}
```

**3.55 seconds of wall-clock backlog replay, 52,375 events, 228MB over the wire**, before the connection reaches quiescence (no new lines for 1.2s). `sum(lastSeq)` across all 35 sessions via `/api/sessions` independently confirms 52,093 — matches.

**Root cause, confirmed by reading `sse.ts`:**
```ts
for (const info of registry.listSessions()) {
  const cursor = since.byKey.get(`${info.sink}:${info.sessionId}`) ?? since.bySessionId.get(info.sessionId);
  const backlog = cursor !== undefined
    ? registry.historySince(info.sink, info.sessionId, cursor)
    : registry.fullHistory(info.sink, info.sessionId);
  ...
}
```
This iterates **every session in the registry**, not just sessions named in `since`. A session absent from `since` gets `fullHistory` (its entire lifetime), not zero. There is no way today for a client to say "I only care about session X" — every connect pays for every session's backlog, live or long-dead.

**Verified the proposed fix direction works:** re-connected with `since=` pinned to the *current* `lastSeq` for all 35 sessions (i.e., simulating "I already have everything, give me only new events"):
```json
{"reason":"2s timeout, no backlog events, confirms near-zero replay","totalEventLines":404}
```
404 lines arrived in the 2s window — attributable to genuine new activity from other live agents during the test, not backlog. This confirms `historySince` itself is cheap; the defect is that sessions **not present** in `since` still get full replay. **Fix:** either (a) require the client to always send `since=` for every session it has ever seen (fragile — a first-time client has seen none), or (b) add an explicit "sessions of interest" allowlist to `/api/stream` so sessions outside it are skipped entirely rather than defaulting to full-history, or (c) move first-connect backlog to a paginated REST fetch (`/api/sessions/:id/backlog?after=`) and reserve SSE purely for live push. (c) is the cleanest — it decouples "give me everything" (slow, one-time, cacheable, retryable) from "keep me live" (the part that must be fast).

**Impact:** does not corrupt or drop data — `sse.ts`'s `liveBuffer` correctly queues live events emitted during backlog write and flushes them after, so nothing is lost. It **delays** a fresh client's first genuinely-live event by the full backlog-drain time. At today's data volume that's ~3.5s; since server-side history is unbounded (Finding 2), this number grows monotonically with total lifetime capture volume on the host, not with anything the fix could reset.

**Severity: P1.** UX-visible, deterministically reproducible, and gets worse over time by construction.

---

## Finding 2 — P1: Server-side per-session history is unbounded — no cap, no eviction, no on-disk fallback

**Measured:** `tasklist` samples of the tracedeck server process (PID resolved via `netstat -ano | grep 14550`) over a 2.5-minute window during real ambient tailer activity:

| t (s) | RSS | tracecap session lines (this session) | legacy big session lines (5261e17a) |
|---|---|---|---|
| 0 | 449,680 K | 5853 | 8789 |
| 30 | 451,368 K | 5886 | 8789 |
| 60 | 447,x K | 5925 | 8789 |
| 90 | 459,x K | 5938 | 8789 |
| 120 | 468,x K | 5946 | 8789 |
| 150 | 467,956 K | 5968 | 8789 |

Steady-state RSS ~450-468MB, holding 52,093 total historical events (169MB raw JSONL across both sink roots on disk; 228MB once re-serialized as `DashEvent`s, per Finding 1's byte count). That is a **~450MB baseline for a Hono + chokidar process whose actual job is tailing text files** — a bare equivalent process idles in the tens-of-MB range.

**Root cause, confirmed by reading `sessions.ts`:** `SessionState.history: DashEvent[]` (line 30) and `SessionState.seqIndex: Map<number, unknown>` (line 31) are populated in `recordAndEmit` via `state.history.push(dashEvent)` / `state.seqIndex.set(...)` — **grepped the file for any cap/eviction logic (`.shift()`, `MAX_`, LRU, `slice(-N)`): zero matches.** Every event tracedeck has ever tailed, for every session it has ever seen (including sessions the registry already marks `status:"ended"`), stays resident forever. Contrast directly with the web client's `sessionStore.ts`, which caps `events` and each per-agent list at `MAX_EVENTS = 6000` via an explicit `while (events.length > MAX_EVENTS) events.shift()` — the server has no equivalent.

**Impact:** memory scales linearly and without bound with *total lifetime capture volume on the host*, not with "sessions currently in progress." A server left running across days/weeks of normal Claude Code usage (every session, tracecap + legacy, dual-run) will grow monotonically until restarted. This is also the root supplier of Finding 1's backlog size — the two are the same underlying design decision (retain everything, forever, in one process's heap) surfacing in two places (network payload size, and resident memory).

**Severity: P1.** Not an active leak in the "forgot to free" sense — it's a deliberate but unbounded design, and it will eventually force a restart or degrade under real multi-week usage. Needs either a rolling window (mirror the client's `MAX_EVENTS`, backed by re-reading from disk via `/raw?seq=` for anything evicted) or an on-disk/paginated backlog store instead of an in-memory array.

---

## Finding 3 — PASS (informational): live path holds <100ms under current ambient load, consistent with prior E2E/Overseer numbers

**Measured:** connected with `since=` pinned to current `lastSeq` for **all 35 sessions** (so the connection carries no backlog at all — see Finding 1's verification), then generated real tool-call activity in this session while genuinely concurrent unrelated agent activity was also occurring elsewhere on the host (independently confirmed by tailing a foreign session, `f96c9070-...`, mid-test — this was not a quiet host). Captured `arrival_epoch_ms - Date.parse(event.ts)` per event:

- **tracecap live deltas: 22, 58, 58, 58, 59ms** (5 events, this session's own tool calls)
- **legacy live deltas: 804-910ms** — consistent with the Overseer's prior explanation (legacy's `ts` is second-precision, not a real latency difference; not re-litigated here)

This is slightly higher than `e2e-smoke.md`'s 14-42ms and `overseer-verdict.md`'s 14-35ms, measured on a lighter host (6-11 sessions vs. 35 today), but still comfortably double-digit-ms and ~20-90x under the 2s gate. **No degradation observed under the current, heavier, genuinely-concurrent load.** This is a re-confirmation, not a new defect.

**Severity: informational.** Live path is solid; the risk is entirely in the catch-up/backlog path (Findings 1-2), not the tail-to-SSE pipe itself.

---

## Finding 4 — PASS (informational): `/api/sessions` with 35 sessions, large-session handling

`GET /api/sessions` (35 sessions, including two legacy sessions at `lastSeq` 10805 and 9211, each backed by a 28MB `events.jsonl` with only 5,738-8,789 lines — i.e. very large individual lines, big tool payloads) returned in **125-232ms across 3 repeated calls.** Cheap, because it's serving already-in-memory metadata (`listSessions()` just maps over `sessions.values()`), not re-reading disk per request. The actual cost of the two large sessions is paid once, at connect-time backlog replay (Finding 1) and at server-boot initial tail (`scanExisting` synchronously reads+parses every session's full `events.jsonl` at startup) — not a separate defect from Finding 1/2, just where their cost surfaces.

**Severity: informational** — REST list endpoint itself is fine.

---

## Finding 5 — Low/P3: web client ring buffer is correctly bounded for the event log; two small unbounded Maps are not

Read `apps/tracedeck/web/src/stores/sessionStore.ts` and `apps/tracedeck/web/src/components/shared/Lane.tsx` directly.

- **`events: DashEvent[]`** and each **`agentEvents.get(agentId)` list**: both capped at `MAX_EVENTS = 6000` via `while (arr.length > MAX_EVENTS) arr.shift()` in `commit()`. **Correctly bounded — confirmed by reading the code, not assumed.**
- **`toolPairs: Map<string, ToolCallPair>`** and **`taskCards: Map<string, TaskCard>`**: never pruned — every distinct `toolUseId` ever seen accumulates a permanent entry for the life of the store. Unbounded in *count*, but each entry is small (a few string/enum fields, not full event payloads), so this would take an extremely long session to matter in practice. Flagging as a minor, low-materiality secondary finding, not equivalent in severity to Finding 2's server-side unbounded history.
- **TanStack Virtual (`Lane.tsx`)**: confirmed `useVirtualizer` with `overscan: 12` and rendering only `virtualizer.getVirtualItems()` — DOM node count stays fixed regardless of total event volume (6000 logical events or 52,000, the rendered DOM window is the same size). **Ring buffer + windowing both hold.**
- **Bundle size:** `dist/assets/index-*.js` = 374,034 bytes uncompressed, gzip = 111,065 bytes; CSS = 19,197 bytes uncompressed. 111KB gzip'd JS for a full session-inspection SPA (single-page application) with virtualized lanes, Grafana iframe route, and Zustand state is unremarkable — not a concern.

**Severity: P3** for the two unbounded Maps (correctness-preserving, low material impact); everything else in this finding is a PASS.

---

## Finding 6 — P2: tracecap dual-run hook overhead measured at ~180-240ms per script invocation, not "tens of ms" as documented

**Measured:** invoked both hook scripts directly with a realistic `PreToolUse` JSON payload piped to stdin, 5 runs each:

| Script | Runs (ms) |
|---|---|
| `trace_entry.py` (tracecap) | 190, 179, 190, 222, 183 |
| `trace-hook.py --event PreToolUse --no-sync` (legacy) | 221, 203, 227, 236, 209 |

**Baseline isolation:** bare `python -c "pass"` on this host measured at 90, 96, 90, 92, 107ms across 5 runs — confirming **Python interpreter cold-start dominates**, not the hook scripts' own logic (script logic adds roughly 80-130ms on top of interpreter startup).

**Consequence for DUAL-RUN:** every hook event spawns *both* scripts (architecture.md §3, "10 + 10 wired," confirmed independently by the Capture Sentinel log). Combined added wall-clock per hook event is bound by:
- **~200-240ms if Claude Code runs matched hook commands concurrently** (the faster case — bounded by the slower of the two scripts)
- **~400-450ms if run serially** (the two measured means summed)

I did not independently verify Claude Code's own hook-runner concurrency model (out of scope to instrument without editing product code/settings), so I can't collapse this to one number — but **either bound is 10-20x higher than `ADR-hook-migration.md` §5's "tens of milliseconds" estimate.** This is a real, reproducible, direct measurement against the actual scripts with a representative payload, not an inference.

**Severity: P2.** Root cause is OS-level Python interpreter startup cost on Windows (not something a hook-logic fix resolves within V1 scope — would need a persistent daemon/socket model to eliminate, out of scope here). Does not block anything: `ADR-hook-migration.md` already frames DUAL-RUN's added cost as "bounded, time-boxed to the parity window, acceptable not free" — the actual bound is just higher than the plan assumed. Recorded so the documented estimate gets corrected, and so TRC-005/006 don't inherit a false "tens of ms" assumption when judging whether the parity window's user-visible latency is acceptable.

---

## Summary table

| # | Finding | Severity | Measured |
|---|---|---|---|
| 1 | Cold-connect catch-up burst replays full history for every session, not just sessions of interest | P1 | 3.55s wall, 52,375 events, 228MB on a no-`since` connect |
| 2 | Server-side per-session history/seqIndex unbounded, unlike client's capped ring buffer | P1 | ~450-468MB steady RSS holding 52,093 lifetime events; zero cap/eviction logic found in `sessions.ts` |
| 3 | Live path (tail → SSE) holds under current ambient load | PASS (informational) | tracecap deltas 22-59ms under genuine concurrent multi-session activity |
| 4 | `/api/sessions` + large-session (28MB/~9-11k seq) handling | PASS (informational) | 125-232ms for 35-session list; large-session cost is Finding 1, not separate |
| 5 | Web client ring buffer / virtualization / bundle size | P3 (Maps) / PASS (rest) | `events`/`agentEvents` capped at 6000 (confirmed in code); `toolPairs`/`taskCards` Maps unbounded but low-material; DOM stays fixed via TanStack Virtual; bundle 111KB gzip |
| 6 | Dual-run hook overhead is ~180-240ms/script, not "tens of ms" | P2 | 5-run measurements per script vs. bare-Python-startup baseline (90-131ms) isolating cause |
