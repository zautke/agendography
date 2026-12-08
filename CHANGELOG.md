# Changelog

## [Unreleased]
### Fixed
- tracedeck-app serves within ~1 s of start whatever the sink volume (INC-2026-12-008): the HTTP server listens before the boot scan; the scan runs async, newest sessions first, one session per event-loop turn, and indexes list metadata from bounded head/tail windows instead of draining every file; `/healthz` reports `ready`/`indexed`/`total`. Tailer reads 1 MB per call and drops lines over 32 MB instead of buffering them. An unreadable sink file (EACCES) in a watcher handler is logged instead of crashing the process.
### Added
- Compose healthcheck for `tracedeck-app` on `/healthz`.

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
