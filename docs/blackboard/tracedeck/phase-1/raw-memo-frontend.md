# Raw Memo — React realtime dashboard stack (gathered 2026-07-06, TRC-001 fieldwork)

## 1. Server: file-tail → browser push
- **SSE > WebSocket** for one-way streams (2026 consensus, Ably/websocket.org/rxdb). SSE = plain HTTP, auto-reconnect w/ Last-Event-ID. WS only for bidirectional. HTTP/1.1 ~6-conn/origin cap → multiplex all sessions over ONE SSE endpoint.
- **Framework: Hono** (hono@4.12.28 + @hono/node-server@2.0.8). ~14KB. First-class `streamSSE` helper (hono/streaming): `app.get('/sse', c => streamSSE(c, async s => { s.onAbort(...); while(!s.aborted){ await s.writeSSE({data,event,id}) } }))`. Client: native EventSource sufficient.
- **File watching: chokidar v5.0.0** (ESM-only, Node≥20.19; v4.0.x if CJS). v4+ dropped globs, 13→1 deps.
- **Windows 11 verified:** libuv opens files `FILE_SHARE_READ|WRITE|DELETE` (libuv src/win/fs.c fs__open) — tailing actively-written JSONL is SAFE. `fs.watch` on a dir locks it against rename/delete → watch per-session dir shallow, not deep tree. Tail: chokidar `change` → fs.read from persisted offset → split `\n`, buffer trailing partial line. Options: awaitWriteFinish, usePolling fallback. Prior art: lucagrulla/node-tail.

## 2. Client stack (npm versions 2026-07-06)
- vite **8.1.3** (Rolldown/Oxc), react **19.2.7**, zustand **5.0.14**, jotai 2.20.1, @tanstack/react-virtual **3.14.5**, uplot **1.6.32**, echarts 6.1.0.
- **State: zustand** — usable outside React (ingest SSE w/o render), selective subs, transient updates via `store.subscribe()` bypassing rerender. Pattern: one vanilla store per session (partitioning), SSE → ring buffer → **rAF-batched commit** (flush ≤once/frame → ≤60 rerenders/s regardless of event rate).
- **Virtualized list: TanStack Virtual 3.14** chat/logs guide: `anchorTo:'end'`, `followOnAppend`, `scrollEndThreshold`, `isAtEnd()`, `scrollToEnd()`, `measureElement` dynamic heights. Exact-anchorTo-intro-version UNVERIFIED.
- **Charting: uPlot** SOTA streaming — canvas, <50KB; 3600pts@60fps ~10% CPU/12MB vs ECharts 70%/85MB. Integrate useRef + chart.setData() in same rAF flush. Recharts UNSUITABLE (SVG DOM thrash >5K pts).

## 3. JSON viewers + waterfall
- JSON tree: **react-json-view-lite 2.5.0** (perf-focused, react ^18||^19) = best default. react18-json-view 0.2.10 (richer, R19 undeclared). AVOID @textea/json-viewer (MUI peer). shiki **4.3.1** for code/diff (lazy-load).
- **Span waterfall: NO maintained drop-in React component.** Jaeger UI = full app not lib; thundra-trace-chart stale; otel-desktop-viewer=Svelte; teley=Vue; **mesaglio/otel-front** = React+Vite waterfall/flamegraph worth borrowing. Verdict: hand-roll (~150 LOC): rows = TanStack Virtual, bars = positioned divs scaled (t-start)/duration.

## 4. OSS precedents (2025-2026)
- delexw/claude-code-trace — CLOSEST: viewer for ~/.claude/projects JSONL, live tail; Tauri2+React19+Vite, Rust backend, Textual TUI.
- d-kimuson/claude-code-viewer — web client, live monitoring via SSE, WS terminal; TS Node≥22 PWA.
- jhlee0409/claude-code-history-viewer — 25 tools, JSONL+SQLite; Tauri2+React19+Tailwind+Zustand+Vite.
- badlogic/lemmy apps/claude-trace — fetch interceptor → .claude-trace/*.jsonl + HTML viewer.
- winfunc/opcode (20k★ AGPL) — full GUI, timelines/checkpoints/agents/usage.
- **GAP: none render ~/.claude/traces hook-envelope sinks** — all target ~/.claude/projects transcripts or API-proxy logs. tracedeck = novel surface.

## 5. Tailwind
- tailwindcss **4.3.2**. CSS-first: `@import "tailwindcss"` + `@theme`, no JS config, Vite plugin @tailwindcss/vite. Forced-dark: `@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));`

## Recommended stack (one line)
Hono 4.12 + @hono/node-server SSE (single multiplexed endpoint) + chokidar 5 (byte-offset tail, awaitWriteFinish, polling fallback) → Vite 8.1 + React 19.2 + zustand 5 (per-session vanilla stores, rAF commits) + @tanstack/react-virtual 3.14 (anchorTo:'end', followOnAppend) + uPlot 1.6 (canvas, setData on rAF) + react-json-view-lite 2.5 + shiki 4.3 + Tailwind 4.3; waterfall hand-rolled.
