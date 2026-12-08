# INSTRUCTIONAL_INSIGHTS — agentography

Non-obvious learnings and reusable patterns. Append-only, dated.

## 2026-12-08
- Boot work must never gate `listen()`. A synchronous drain of every session dir scaled boot
  time with total sink volume (17.45 GB → >20 min, then ENOMEM under host RAM pressure). Listen
  first, index newest-first in bounded windows, hydrate on demand.
- Do not `readSync` whole files from a Windows bind mount: read bounded windows (1 MB) and cap
  oversized lines.
- Uncaught errors inside chokidar handlers (e.g. EACCES on a file being rotated) kill the
  process; guard every watcher callback.
- A compose healthcheck is what makes "running but not serving" visible in `docker ps`.
- OTLP exporter: passing an explicit `headers` dict bypasses the SDK's env parsing. Parse with
  `opentelemetry.util.re.parse_env_headers(raw, liberal=True)` so `Bearer%20tok` decodes and
  the literal-space form still works.
- Renaming a GitHub branch that is the head of an open PR closes the PR; open a replacement.
- `git filter-repo` extraction drops gitignored files (here `pnpm-lock.yaml`); check the
  lockfile survived before the first image build.
- Line endings: `* text=auto` alone does not give CRLF checkouts on a host whose
  `core.autocrlf=input`; the host config is half of the fix.
