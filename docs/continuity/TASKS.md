# TASKS — agentography

Checkbox state. Supersede with dated notes; do not delete history.

## Open (2026-12-08)
- [ ] INC-2026-12-008 follow-ups (incident is RES-4, mitigated; close at RES-5 when done):
  - [ ] Bound unscoped `GET /api/stream` replay and large-session hydration (tail-first or
        sliced). An unscoped stream or opening the 3.5 GB session freezes the server for
        48–75 s (self-recovers).
  - [ ] Watcher CPU ~47–67% at rest (polling ~28k files every 2 s).
  - [ ] Chrome live check (user-impersonation, screenshots, console) of the UI after the boot
        fix. Blocked by `adagio.local` resolution: the connected Chrome is on largo, where
        `.local` resolves intermittently. The web client aborts its `/api/sessions` probe after
        1200 ms.
  - [ ] Some legacy trace files are unreadable by the container user (EACCES, logged/skipped).
  - [ ] Idle sessions' first new batch is hydrated silently, not pushed live (pre-existing).
- [ ] `markDeleted` keeps a removed session listed as `ended`, and opening it reads a missing
      directory. After `trace-curate.py --apply`, 2989 archived sessions stayed listed until
      `tracedeck-app` restarted. Drop removed sessions from the list instead.
- [ ] Run `trace-curate.py` on a schedule (policy: keep the 50 richest + hot, rest to cold).
- [ ] Re-verify largo `trace-prune-local` exits 0 now that the app serves (it refused while the
      app was starved: "could not list remote sink /traces/current").
- [ ] largo agy login (user, once, GUI terminal OAuth); then a live `agy -p` on largo must show
      `service.name=agy` spans with `host.name=largo.local`.
- [ ] Migrate `docs/blackboard/tracedeck/` (legacy names) into this continuity set by role.
- [ ] ADR: unified event schema (Phase 2 in PLANS).
- [ ] Decide fate of zautke/trace-capture (absorb or archive).
- [ ] Promote `development` → `main` (MAJOR bump) once Phase 1 is verified end to end.

## Done
- [x] 2026-12-08 0.7.0: `tracecap/scripts/trace-curate.py`. Kept the 50 most signal-rich
      sessions + 11 hot (12.33 GB) in `~/.claude-traces`; moved 2990 (5.17 GB) to
      `F:\cold-storage\claude-traces` with a restore manifest. App boot 5 s, 82 sessions.
- [x] 2026-12-08 `adagio.local` from largo: IPv6 was unbound on adagio's Wi-Fi, so AAAA got no
      answer and macOS waited its 5 s mDNS timeout on every lookup. Bound IPv6 on Wi-Fi:
      lookup 5.01 s → 0.007 s.
- [x] 2026-12-06 Extracted tracedeck + tracecap from dot-agents with full history.
- [x] 2026-12-07 Renamed agendography → agentography (repo, paths, env var, certs, kb).
- [x] 2026-12-07 0.2.0: TLS OTLP gateway, OpenCode prompt strip, opt-in Langfuse, lockfile.
- [x] 2026-12-07 0.3.0: tracecap runbook/docs/sync scripts moved in; largo LaunchAgents repointed.
- [x] 2026-12-07 `.gitattributes` (LF in repo, native checkout, shell LF).
- [x] 2026-12-08 0.4.0: agy OTel hook adapter (live on adagio; header decoding fixed).
- [x] 2026-12-08 0.5.0: boot-scan outage fix (INC-2026-12-008 restored 03:19:21Z).
- [x] 2026-12-08 0.6.0: continuity set adopted (this file).
