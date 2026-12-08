# CURRENT_TASK_STATE — agentography

Rewritten in place. A tabula-rasa agent starts here.

## As of 2026-12-08T03:35Z
- `development` = release 0.6.0 (this continuity set). Releases this cycle: 0.2.0 TLS gateway,
  0.3.0 tracecap scripts, 0.4.0 agy hook, 0.5.0 boot-scan fix, 0.6.0 continuity docs.
  `main` not yet promoted.
- No open PRs. Merged-branch worktrees removed. adagio and largo clones on `development`.
- Production (adagio, compose project `tracedeck`, from `C:\Users\me\dev\agentography\tracedeck`):
  gateway, LGTM and app all up; app healthy, boot scan of 3066 sessions in 47.7 s.
  **Host port for UI and API is 14551** (container 14550). Grafana :4350; OTLP 14317/14318/14319.
- INC-2026-12-008: restored (RES-4, mitigated). Follow-ups are in TASKS.

## Next action
1. Bound unscoped `/api/stream` replay and large-session hydration (TASKS, first item).
2. When `adagio.local` resolves reliably, do the Chrome live check and close the incident
   (RES-5).
3. Bring the trace-retention decision to the user.

## Do not
- Probe `GET /api/stream` without `session=`/`since=` against production: it replays every
  session (110 MB in 6 s) and freezes the server for ~48 s.
- Run `docker compose down -v`, delete trace data, or fall back to IP literals.

## Pointers
- kb hub `projects/agentography/agentography-project-hub`; handoff
  `projects/agentography/agentography-handoff-prompt-for-the-repo-agent`; run ledger and
  release log under `projects/agentography/`.
