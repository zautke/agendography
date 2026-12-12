# Changelog

## [0.8.0] - 2026-12-11
### Fixed
- **Opening a large session froze TraceDeck.** A cold open drained the session's whole `events.jsonl` synchronously, at ~40 ms per MB. Every client, the SSE heartbeats and `/healthz` stopped meanwhile: 140 s for a 3.55 GB session. An unscoped `/api/stream` was frozen for 227 s, and 393 of 1,176 `/healthz` probes failed.
  - `readTailLines` now reads only the last `MAX_EVENTS` lines, backward, one 1 MB chunk per event-loop turn. The tailer resumes at the window's end, and the ring ends up holding exactly what a full drain would.
  - Hydrate is async: one load per session, shared by every reader, yielding per 1 MB parsed.
  - Live arrivals and legacy files take the same path.
  - Replay suppression is per session, so one session's load cannot swallow another's live events.
  - Measured on the real corpus (9 sessions, 1 MB to 3.55 GB): backlog delivered in 0.05–1.7 s at every size, and no `/healthz` probe over 1 s (was up to 762 per open). Unscoped stream: 6.1 s, `/healthz` p50 5 ms, no failures.
- **Live SSE writes were fire-and-forget, so a client that stopped reading grew the heap without bound** (+150 MiB over the no-client control in 120 s at 50 lines/s).
  - Every frame now goes through one serialized, awaited write chain.
  - A client more than `MAX_CLIENT_LAG_BYTES` (8 MiB) behind is dropped and its socket destroyed. This counts queued frames plus live events held while its backlog replays. Measured: dropped at 8.4 MB, with memory equal to the control.
  - Reconnects resume from `Last-Event-ID`.
  - Replay yields per 1 MB written. A fast reader used to keep every write on a microtask and hold the loop for the whole window: 2.1 s for 57 MB.
- **An unreadable file during a live poll (EACCES while the host writer holds it) is logged, not fatal.** The poll had moved into a promise continuation, outside the watcher's try/catch, and crashed the bench on the real sink.
### Added
- `tracedeck/scripts/tolerance.mjs`: one load against a running server. It probes `/healthz` every 100 ms and samples `docker stats`, in `stream`, `stall` or `idle` mode, and prints one JSON line.
- `tracedeck/scripts/live-append.mjs`: replays real tracecap lines into a live session at a fixed rate.

## [0.7.0] - 2026-12-08
### Added
- `tracecap/scripts/trace-curate.py` (uv script): ranks a sink's sessions by signal (distinct tools, tool calls, prompts, subagents, distinct events, assistant turns, active minutes, both capture planes; log-scaled), keeps the top `--keep` (default 50) plus sessions written within `--hot-hours`, moves the rest to `--archive` and writes a `_manifest-<ts>.json` there. Dry run unless `--apply`. Safe on a live sink: freshness rechecked before each move, files vanishing mid-scan tolerated, fields read from the whole event envelope, overlapping sink/archive refused (exit 2), archive collisions skipped and reported, and every run writes its own manifest (exclusive create) recording each outcome (`moved`, `kept-hot`, `skipped-collision`, `failed`). `test_trace_curate.py`: 6 tests.

## [0.6.0] - 2026-12-08
### Added
- `docs/continuity/`: the canonical six-file continuity set (PLANS, TASKS, CURRENT_TASK_STATE, SESSION_LOG, REMEMBER, INSTRUCTIONAL_INSIGHTS) carrying project state, invariants, open work and lessons for any agent picking up the repo.

## [0.5.0] - 2026-12-08
### Fixed
- tracedeck-app serves within ~1 s of start whatever the sink volume (INC-2026-12-008): the HTTP server listens before the boot scan; the scan runs async, newest sessions first, one session per event-loop turn, and indexes list metadata from bounded head/tail windows instead of draining every file; `/healthz` reports `ready`/`indexed`/`total`. Tailer reads 1 MB per call and drops lines over 32 MB instead of buffering them. An unreadable sink file (EACCES) in a watcher handler is logged instead of crashing the process.
- An SSE client that connects while the boot scan is still running receives a session's backlog when the scan indexes it (registry `session-indexed` event), instead of a blank session until reload.
### Added
- Compose healthcheck for `tracedeck-app` on `/healthz`.

## [0.4.0] - 2026-12-07
### Added
- `tracecap/agy/agy_otel_hook.py`: a uv PEP 723 hook that turns Antigravity CLI (agy) PostToolUse, PostInvocation and Stop events into OTLP spans (`service.name=agy`) with token usage from the conversation transcript. It always exits 0 and exports from a detached process. It reads `AGENT_OTEL_*` (optionally through `--machine-env`) or the standard `OTEL_EXPORTER_OTLP_ENDPOINT`/`_HEADERS`.
- `tracecap/agy/test_agy_otel_hook.py`: payload-to-span mapping and header-parsing checks.
### Fixed
- OTLP headers go through the SDK's `parse_env_headers(liberal=True)`, so a percent-encoded `Authorization=Bearer%20…` is decoded instead of sent literally (which got 401).
## [0.3.0] - 2026-12-07
### Added
- `tracecap/RUNBOOK.md`, `tracecap/docs/trace-capture.md` and `tracecap/scripts/` (`trace-sync-adagio.sh`, `trace-prune-local.sh`, `test_trace_sync_adagio.py`) moved here from dot-agents; hooks resolve them through `AGENTOGRAPHY_HOME`.
- `tracecap/tracecap/tests/test_hook_protocol.py`: the `trace_entry.py` half of the hook-protocol test.
### Changed
- The braisenly tracecap divergence is recorded; agentography keeps its eventstream sink default (`~/.tracecap-traces`).
## [0.2.0] - 2026-12-07
### Added
- TLS OTLP/HTTP receiver `otlp/tls` with bearer auth on `OTLP_HTTPS_PORT` (14319); private CA and server cert from `tracedeck/scripts/new-otel-certs.ps1` into `OTEL_CERT_DIR`.
- `transform/strip_opencode_prompts` drops `ai.prompt*` from `service.name=opencode*` spans.
### Changed
- `.gitattributes`: the repo stores LF and checkouts use native line endings; shell scripts stay LF.
- Langfuse fan-out is opt-in (`collector.langfuse.yaml` + `compose.langfuse.yml`); endpoint from `LANGFUSE_OTLP_ENDPOINT`.
- Project renamed agendography → agentography; cert dir `~/.agentography/certs`.
### Fixed
- `pnpm-lock.yaml` restored so the app image builds with `--frozen-lockfile`.
### Removed
- `TRACE_OTEL` from tracecap config.
