# TRC-001 Sources

All dates below are "date checked", either during original fieldwork (2026-07-06, per raw memos) or during this delta-verification pass (also 2026-07-06). Grouped by topic. Primary sources (official docs, official repos, registries, release pages) are marked **[P]**; secondary/community sources are marked **[S]**.

## Claude Code OTel / telemetry

1. **[P]** https://code.claude.com/docs/en/monitoring-usage — env var matrix, metrics, events. Checked 2026-07-06.
2. **[P]** https://code.claude.com/docs/en/agent-sdk/observability — span tree documentation. Checked 2026-07-06.
3. **[P]** https://registry.npmjs.org/@anthropic-ai/claude-code/latest — direct registry query confirming CLI latest = 2.1.202. Checked 2026-07-06 (delta re-verification).
4. **[P]** https://github.com/anthropics/claude-code/issues/53954 — "OTel enhanced telemetry beta: streaming mode (Agent SDK/ACP) only emits claude_code.llm_request". Checked 2026-07-06 (delta re-verification).
5. **[P]** `gh api repos/anthropics/claude-code/issues/53954` — authoritative issue metadata: state=closed, state_reason=not_planned, created 2026-04-27, closed 2026-05-29. Checked 2026-07-06 (delta re-verification).

## Claude Code community dashboards/examples

6. **[S]** https://github.com/ColeMurray/claude-code-otel — collector→Prom+Loki→Grafana, no Tempo. Checked 2026-07-06.
7. **[S]** https://github.com/acreeger/claude-code-metrics-stack — compose stack, auto-provisioned dashboard. Checked 2026-07-06.
8. **[S]** grafana.com dashboards 25255 ("Claude Code Metrics (Prometheus)"), 25052 ("Claude Code", Azure/KQL), 24993, 24640 (VictoriaStack). Checked 2026-07-06.
9. **[S]** https://github.com/NikiforovAll/ccdashboard, https://github.com/aygp-dr/claude-code-metrics-lab — additional Claude Code dashboard stacks. Checked 2026-07-06.
10. **[S]** SigNoz, Quesma, tcude.net, General Analysis — blog coverage of Claude Code OTel (incl. traces). Checked 2026-07-06.

## Grafana / Tempo

11. **[P]** https://github.com/grafana/grafana/releases — Grafana OSS latest = 13.1.0, released 2026-07-01 15:18 UTC; patch trains 13.0.3/12.4.5/12.3.8/11.6.16 released 2026-06-23. Checked 2026-07-06 (original + delta re-verification, WebFetch direct).
12. **[P]** https://grafana.com/blog/grafana-13-1-release-all-the-latest-features/ — 13.1 release notes. Checked 2026-07-06.
13. **[P]** https://grafana.com/docs/grafana/latest/administration/provisioning/ — classic file-based dashboard provisioning. Checked 2026-07-06.
14. **[P]** https://github.com/grafana/docker-otel-lgtm — otel-lgtm all-in-one image. Checked 2026-07-06.
15. **[P]** https://github.com/grafana/docker-otel-lgtm/releases + `gh api repos/grafana/docker-otel-lgtm/releases/latest` — latest tag v0.28.0, published 2026-05-15T09:57:13Z, confirmed still latest (next-newest v0.27.1, 2026-05-08). Checked 2026-07-06 (delta re-verification, GitHub API direct).
16. **[S]** Web search citing v0.28.0 release notes/Dockerfile — bundled versions: OTel Collector v0.151.0, Grafana v13.0.1, Tempo v2.10.5, Prometheus v3.11.3, Loki v3.7.1. Checked 2026-07-06 (delta re-verification).
17. **[P]** https://github.com/grafana/grafana/issues/77551 — Loki live-tail not supported in dashboard panels (Explore only), open as of 2026-07-06.
18. **[P]** Grafana embed guide (grafana.com), updated 2026-05-15 — iframe is the only supported external-app embed path; `allow_embedding`/anonymous Viewer config. Checked 2026-07-06.
19. **[P]** https://github.com/grafana/tempo — Tempo v3.0.2 (2026-06-09), monolithic single-binary mode retained. Checked 2026-07-06.
20. **[P]** https://github.com/grafana/tempo/tree/main/example/docker-compose/single-binary — reference single-binary compose config. Checked 2026-07-06.
21. **[S]** dashboard-linter v0.2.0 (2026-06-18) — Prometheus-datasource-only linter. Checked 2026-07-06.

## Frontend / server stack (npm registry, direct queries — all delta-verified 2026-07-06)

22. **[P]** https://registry.npmjs.org/hono/latest — 4.12.28. Checked 2026-07-06.
23. **[P]** https://registry.npmjs.org/vite/latest — 8.1.3. Checked 2026-07-06.
24. **[P]** https://registry.npmjs.org/chokidar/latest — 5.0.0. Checked 2026-07-06.
25. **[P]** https://registry.npmjs.org/zustand/latest — 5.0.14. Checked 2026-07-06.
26. **[P]** https://registry.npmjs.org/@tanstack/react-virtual/latest — 3.14.5. Checked 2026-07-06.
27. **[P]** https://github.com/paulmillr/chokidar — v5 ESM-only, Node≥20.19 requirement. Checked 2026-07-06.
28. **[S]** libuv source (`src/win/fs.c`, `fs__open`) — Windows file-share flags confirming safe tail of actively-written files. Checked 2026-07-06.
29. **[S]** Ably / websocket.org / rxdb — SSE-vs-WebSocket 2026 consensus articles for one-way streaming. Checked 2026-07-06.
30. **[S]** TanStack Virtual chat/logs guide (tanstack.com) — `anchorTo:'end'`, `followOnAppend` pattern. Checked 2026-07-06.
31. **[S]** uPlot vs ECharts benchmark citations (~10% CPU/12MB vs 70%/85MB at 3600pts/60fps). Checked 2026-07-06.

## Precedent survey (OSS projects targeting Claude Code transcripts/traces)

32. **[S]** https://github.com/delexw/claude-code-trace — Tauri2+React19+Vite, Rust backend, live tail of `~/.claude/projects`. Checked 2026-07-06.
33. **[S]** https://github.com/d-kimuson/claude-code-viewer — SSE live monitoring, WS terminal. Checked 2026-07-06.
34. **[S]** https://github.com/jhlee0409/claude-code-history-viewer — JSONL+SQLite, Tauri2+React19. Checked 2026-07-06.
35. **[S]** badlogic/lemmy `apps/claude-trace` — fetch interceptor → JSONL + HTML viewer. Checked 2026-07-06.
36. **[S]** https://github.com/winfunc/opcode — full GUI, AGPL, 20k★. Checked 2026-07-06.
37. **[S]** https://github.com/mesaglio/otel-front — React+Vite waterfall/flamegraph reference (not a dependency). Checked 2026-07-06.

## Primary source count

**20 of the 37 sources above are marked [P]** (official docs, official GitHub repos/releases, npm registry direct queries, GitHub API direct queries) — well above the ≥10 dated-primary-source gate.
