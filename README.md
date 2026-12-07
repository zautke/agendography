# agendography

Capture, store and visualize everything a coding-agent session does.

Imported with full history from `zautke/dot-agents` (2026-12-06). The two
projects below will be merged and improved here.

| Path | What | Origin in dot-agents |
|---|---|---|
| `tracecap/` | Claude Code hook capture (Plane 1 `events.jsonl`, Plane 2 `eventstream.jsonl`). Stdlib-only Python. Entry: `tracecap/trace_entry.py`. | `platform/claude/hooks/tracecap`, `platform/claude/hooks/trace_entry.py` |
| `tracedeck/` | Live trace UI (Hono server + web), OTel gateway, Grafana LGTM. | `apps/tracedeck` |
| `docs/blackboard/tracedeck/` | Design blackboard: contracts, architecture, phase findings. | `docs/blackboard/tracedeck` |

## Quick start

```powershell
# tracecap self-test
python tracecap/tracecap/tests/test_tracecap.py

# tracedeck stack (needs tracedeck/.env from .env.example)
cd tracedeck; pnpm install; pnpm run up
```

## Branches

Feature work branches from `development` and returns by reviewed PR.
`main` receives only verified `development`.
