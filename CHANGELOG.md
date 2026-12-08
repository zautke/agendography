# Changelog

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
