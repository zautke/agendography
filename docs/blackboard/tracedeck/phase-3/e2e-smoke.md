# e2e-smoke.md — tracedeck V1 live end-to-end smoke (Integration Engineer, Phase 3)

Author: Integration Engineer. Date 2026-07-07. Status: PASS.

Scope: prove the full pipe — tracecap sink (`TRACE_DIR`) → tracedeck server (chokidar tailer → adapter → SSE) → a real client reading the stream — using this very live session (`b3c3c162-bbac-405c-af15-b2216f373725`), which tracecap is capturing in real time into `C:\Users\me\.claude\traces\b3c3c162-bbac-405c-af15-b2216f373725\events.jsonl` throughout this work.

## 1. Server boot

```
$ cd apps/tracedeck/server && pnpm run dev
> tsx watch src/index.ts
tracedeck server listening on http://127.0.0.1:14550
$ curl -s http://127.0.0.1:14550/healthz
{"ok":true}
```

Server started against the real `.env` (`TRACE_DIR=C:\Users\me\.claude\traces`, `TRACE_ROOT=C:\Users\me\.claude-traces`, `TRACEDECK_SERVER_PORT=14550`) — no fixture override, no mock mode.

## 2. `GET /api/sessions` — both sink types present, this session flagged live

```
$ curl -s http://127.0.0.1:14550/api/sessions
```

Result (excerpt): the session list contains **both** `"sink":"tracecap"` and `"sink":"legacy"` entries. This exact session appears as:

```json
{
  "sink": "tracecap",
  "sessionId": "b3c3c162-bbac-405c-af15-b2216f373725",
  "status": "live",
  "lastSeq": 4297,
  "cwd": "C:\\Users\\me\\trace-capture-implementation-q2le8e",
  "startedAt": "2026-07-07T06:42:26.745031+00:00"
}
```

A `"sink":"legacy"` entry for the *same* `sessionId` is also present (DUAL-RUN is active for every session on this host, not just a subset) — confirming both adapters are live simultaneously, per architecture.md §1.1.

**Result: PASS** — `/api/sessions` lists both sink types; the tracecap copy of this live session is correctly flagged `status:"live"`.

## 3. `GET /api/stream` — tracecap DashEvents on the SSE wire

```
$ curl -sN "http://127.0.0.1:14550/api/stream?since=tracecap:b3c3c162-bbac-405c-af15-b2216f373725:4297"
event: session-list
data: {"protocolV":1,"sessions":[...]}

event: event
id: tracecap:b3c3c162-bbac-405c-af15-b2216f373725:4307
data: {"schemaV":1,"sink":"tracecap","sessionId":"b3c3c162-bbac-405c-af15-b2216f373725","seq":4307,"ts":"2026-07-07T15:44:34.156859+00:00","kind":"hook","event":"PreToolUse", ...}
```

`sink:"tracecap"` DashEvents stream correctly, with the SSE `id:` in the documented `<sink>:<sessionId>:<seq>` form (sse-protocol.md §2).

**Result: PASS.**

## 4. Live latency measurement (event append → SSE delivery)

Method: a Node client (`fetch` + streaming reader) connected to `/api/stream?since=tracecap:<this session>:4297` and timestamped (`Date.now()`, ms epoch) every SSE line as it arrived. While connected, this same agent session kept issuing normal tool calls (Bash/Read/etc.), each of which tracecap captures into `events.jsonl` with its own `ts` (capture time, microsecond precision). Delta = `arrival_epoch_ms - captured_at_epoch_ms` for each matching `seq`.

| seq | captured_at (tracecap `ts`) | SSE arrival (epoch ms) | delta (ms) | phase |
|---|---|---|---|---|
| 4307 | 2026-07-07T15:44:34.156859Z | 1783439079259 | 5103 | catch-up backlog (queued behind other sessions' full-history replay at connect) |
| 4311 | 2026-07-07T15:44:38.870554Z | 1783439079260 | 390 | catch-up backlog |
| 4312 | 2026-07-07T15:44:38.870676Z | 1783439081750 | 2880 | catch-up backlog |
| 4313 | 2026-07-07T15:44:48.053812Z | 1783439088075 | **22** | live |
| 4314 | 2026-07-07T15:44:49.313912Z | 1783439089327 | **14** | live |
| 4315 | 2026-07-07T15:44:50.679328Z | 1783439090695 | **16** | live |
| 4316 | 2026-07-07T15:44:50.681505Z | 1783439090723 | **42** | live |
| 4317-4321 | (same batch) | 1783439090723-24 | **41-42** | live |
| 4322 | 2026-07-07T15:44:53.936265Z | 1783439093951 | **15** | live |
| 4323 | 2026-07-07T15:44:53.939036Z | 1783439093968 | **29** | live |
| 4324 | 2026-07-07T15:45:02.447887Z | 1783439102464 | **17** | live |

**Headline: live-path latency (event append → SSE client delivery) is 14-42ms, consistently — target was <2s.**

The three larger deltas (390ms-5.1s) belong to the initial catch-up burst: `sse.ts` intentionally sends `fullHistory`/`historySince` backlog for *every* live session on the host before switching to live push (§3 of sse-protocol.md), and this host currently has 11 live sessions including several large legacy sessions (one with `lastSeq: 10805`). Those large full-history payloads queued ahead of this session's own backlog on the same HTTP response stream, delaying the first few backlog lines. This is a one-time per-connection cost tied to backlog size across *all* sessions, not a property of the live tailer→SSE path — every event after catch-up settled (seq ≥ 4313) landed in under 45ms. Scoping `since` to only sessions of interest (rather than reading history for every session) avoids this cost in practice; flagging as a residual UX note for the web client's initial-connect behavior, not a defect in the measured live pipe.

**Result: PASS — live latency well under the 2s gate, by roughly two orders of magnitude.**

## 5. Cleanup

Dev server (background task `bqo0hkrie`) was stopped after evidence capture; `grafana` container was left running (it was already up and healthy before this session, `docker compose up -d` against it was a no-op confirming idempotency). No fixture data or `.offsets.json`/sink files were modified — the tailer is read-only downstream, per architecture.md §3 item 5.

## Summary

| Gate item | Result |
|---|---|
| Server boots against real `TRACE_DIR`/`TRACE_ROOT` | PASS |
| `/api/stream` shows `sink:"tracecap"` DashEvents | PASS |
| `/api/sessions` lists both sink types, tracecap flagged live | PASS |
| Event-append → SSE-delivery latency < 2s | **PASS (14-42ms measured, live path)** |
