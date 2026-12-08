# REMEMBER — agentography

Durable facts, invariants and pitfalls. Append-only, dated. Corrections are appended, never
rewritten away.

## 2026-12-08
- adagio is Windows: PowerShell only (Bash/MSYS banned). largo is macOS: bash; never zsh.
- largo is disk-constrained: `df -h ~` before any write > 50 MB; no local models.
- Docker runs only on adagio. From largo: `docker --context adagio-ssh …`. Never
  `docker compose down -v`. adagio Docker services are never down (outage = SEV-4/5 incident).
- All servers bind 0.0.0.0; URLs use `adagio.local` from `.env`; no IP literals; ports > 10000.
- Config SSoT: `tracedeck/.env` (untracked; template `.env.example`). Code fails when a
  variable is unset; no hardcoded host defaults.
- Python: uv only (`uv add`, `uv add --script`, `uv run`, `uv tool install`). Node: pnpm only.
- Versions: `development` MINOR+1 per merge, `main` MAJOR+1 per promotion, exactly
  MAJOR.MINOR.PATCH, mirrored in the three `tracedeck/**/package.json` and `CHANGELOG.md`.
  Every bump writes the release surfaces (kb project + org release logs, project + global memory).
- Never merge before Codex review of the PR head has posted and its findings are addressed.
- Private CA: Windows schannel curl needs `--ssl-no-revoke` (no CRL); clients trust
  `~/.agentography/certs/ca.pem` (same file on both hosts; CN `agentography OTel gateway CA`).
- agy (Antigravity CLI) has no native OTLP (antigravity-cli#366, open); spans come only from
  the hook. Token usage is not in the hook payload; it is read from the conversation
  transcript. agy `input_tokens` excludes cache reads.
- Gemini CLI is retired (2026-06-18); do not wire it.
- `adagio.local` resolves to many A records on adagio itself (link-local, WSL vEthernet, VPN);
  PowerShell `Invoke-WebRequest` takes ~4 s per call, curl ~0.3 s. Name-resolution fix is open.
- The tracedeck app reads trace dirs only; it never writes them. Never delete trace data
  without the user's decision.

- tracedeck UI and API share host port **14551** (container 14550); there is no host listener on 14550.
- Never probe `GET /api/stream` without `session=`/`since=` against production: it replays every
  session (110 MB in 6 s) and freezes the server for about 48 s (self-recovers, no restart).
