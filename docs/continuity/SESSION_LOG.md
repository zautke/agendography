# SESSION_LOG — agentography

Running log of every session from every coding CLI. Newest first. Append-only.

## 2026-12-06 → 2026-12-08 — Claude Code (Opus 5.5), adagio session bf4a05a5 (lead) + agents A–H
- 2026-12-06: tracedeck + tracecap extracted from zautke/dot-agents with full history
  (`git filter-repo`; initial commit 02a7fd3). Agents in worktrees:
  - A: OTel gateway TLS receiver, OpenCode prompt strip, opt-in Langfuse, lockfile.
  - B: dot-agents hook rewiring; tracecap runbook/docs/scripts moved in.
  - C: trace-capture history reconcile.
  - D: CLI OTel settings.
  - E: braisenly-plugins 2.0.0, which removed duplicate trace hooks.
  - F: OpenCode v2 config.
- 2026-12-07:
  - Gemini CLI is retired; agy replaces it. agy has no native OTLP. Agent G built the hook
    adapter `tracecap/agy/agy_otel_hook.py` (PR #3) and the dot-agents agy hooks (dot-agents
    #67). It is live on adagio; a largo live run is blocked because agy is not logged in.
  - Renamed agendography → agentography everywhere: repo, clones, `AGENTOGRAPHY_HOME`,
    `~/.agentography/certs` (CA regenerated with the new CN), kb. dot-agents #66 was replaced
    by #70.
  - `.gitattributes` added: LF in the repo, native checkouts; adagio `core.autocrlf=true`.
- 2026-12-08:
  - Merged #1 (0.2.0) and #2 (0.3.0). The tracedeck stack was cut over to the main clone.
    The gateway and Grafana are healthy.
  - The app boot scan crash-looped (ENOMEM; 17.45 GB sink; adagio 0.4 GB RAM free).
    Incident INC-2026-12-008 opened. Agent H is fixing it on `fix/tracedeck-boot-scan`.
  - largo LaunchAgents repointed to `tracecap/scripts`. Prune refuses to run while the app
    is starved.
  - Codex P2 on #3 (OTLP header decoding) fixed in `a258eba`.
- kb: hub `projects/agentography/agentography-project-hub`, run ledger, release log,
  handoff prompt.
- 2026-12-08 (later): Codex P2 on #4 (SSE backlog for clients connected during boot) fixed by H.
  Merged #3 (0.4.0) and #4 (0.5.0). Production cut over at 03:19:20Z: boot scan of 3066 sessions in
  47.7 s, healthy, 0 restarts. INC-2026-12-008 is RES-4 (mitigated). The Chrome live check is
  blocked by `.local` resolution on largo. dot-agents 0.1.0–0.4.0 and trace-capture
  0.2.0–0.3.0 released the same session.
