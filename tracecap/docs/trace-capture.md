# Full Verbatim Trace Capture

> **Moved 2026-12-06** from `zautke/dot-agents` (`docs/trace-capture.md`) into agendography. Paths below are
> agendography-relative. Hooks are wired by dot-agents through the env-contract var
> `AGENDOGRAPHY_HOME` (`settings/global/env-contract.toml`, per-host value in
> `~/.agents/local/.env`); sections describing the `~/.claude/hooks` symlink and
> `bootstrap-symlinks.sh` describe the pre-extraction deployment.

A hook-driven, never-blocking observer that streams a **verbatim** record of every
Claude Code session — model deliberation (thinking), every tool call/result, and all
sub-agent activity — to an append-only JSONL sink **outside** the repo. Stdlib-only
Python; no install step; safe in ephemeral containers.

> The harness already persists a verbatim JSONL transcript (incl. per-sub-agent
> sidechains) under `~/.claude/projects/`. This system **tees those off live** and
> sweeps the surrounding artifacts at session end. Model *thinking* and sub-agent
> sidechains exist **only** in those files — no hook/event/OTel signal carries them —
> which is why the in-container file plane is the system of record.

## Three capture planes

| Plane | Mechanism | Carries verbatim thinking + sidechains? |
|---|---|---|
| **1. In-container files** (default, always on) | hooks → pull-tail transcript+sidechains → SessionEnd sweep | **Yes — only plane that does** |
| **2. Session Event Stream** (`tracecap/eventstream.py`) | external SSE subscriber to `/v1/sessions/{id}/events/stream` | No (backend `session.*`/`agent.*`/`span.*`) |
| **3. OTel push** (env toggle) | `CLAUDE_CODE_ENABLE_TELEMETRY=1` → your OTLP collector | No (verbatim prompts/responses/tool-IO/costs) |

## Layout

```
tracecap/
  trace_entry.py            # single hook entrypoint (all events); never blocks; exit 0
  tracecap/
    config.py  schema.py  writer.py  discover.py  tailer.py  poacher.py
    eventstream.py          # Plane 2 standalone subscriber
    tests/run_tests.sh
settings/global/claude-settings.json   # Plane 1 hooks block (symlinked to ~/.claude/settings.json)
```

### Sink (`$TRACE_DIR/<session-id>/`, mode 0700)

```
events.jsonl       # live normalized stream: hook events + tailed transcript/sidechain lines
eventstream.jsonl  # Plane 2 (if run)
raw/               # SessionEnd verbatim copies: transcript, subagents/+meta, tool-results,
                   #   plans, sessions, session-env, shell-snapshots, backups, ccr-tip, CLAUDE.md,
                   #   precompact/ snapshots
manifest.json      # completion sentinel: counts + per-file sha256 + errors
.offsets.json .lock
```

Each `events.jsonl` line is `{v,ts,seq,session_id,event,...,source,raw}`. **`raw` is the
complete, unmodified payload** (true verbatim); top-level fields are a derived index for
`jq`/grep. `source` ∈ `hook` | `tail` | `tracecap`.

## Trace point reference

Every trace point, by where it sits in the conversation lifecycle, what it captures, when
it is written, and where it lands. There are two Plane-1 write paths: one normalized line
per **hook firing** (`source:"hook"`), and the **verbatim transcript/sidechain lines** the
harness itself writes, lifted by the tailer (`source:"tail"`). The pipeline is identical
for every Plane-1 point: the harness runs `trace_entry.py` with the payload on **stdin** →
`schema.py` builds an envelope → `writer.Sink.append` writes it under an exclusive `flock`
→ it lands in `$TRACE_DIR/<session-id>/events.jsonl`. "Sent" today means *appended to that
local sink*; external shipping is Plane 2 / future.

### A. Hook lifecycle events (`source:"hook"` → `events.jsonl`)

One line each, written the instant the hook fires; `raw` carries the entire hook payload
verbatim. "Tails?" = whether it then pulls new transcript bytes (`TAIL_EVENTS` in
`trace_entry.py`).

| Trace point | Lifecycle position | Captures (`raw.*`) | Tails? |
|---|---|---|---|
| `SessionStart` | Session boot / resume | session_id, cwd, permission_mode | No |
| `UserPromptSubmit` | User submits a prompt, before the model runs | `prompt` (verbatim) | **Yes** |
| `PreToolUse` | Immediately before a tool executes | `tool_name`, `tool_input` | No — no new transcript output yet |
| `PostToolUse` | Immediately after a tool returns | `tool_name`, `tool_input`, `tool_response` | **Yes** — the workhorse |
| `Notification` | A user-facing notification is raised | `message`, `notification_type` | **Yes** |
| `Stop` | Main agent finishes its turn | `reason` | **Yes** — flushes the turn's thinking/text |
| `SubagentStop` | A `Task` sub-agent completes | `reason` (+ agent id if present) | **Yes** — flushes that sub-agent's sidechain |
| `PreCompact` | Just before context compaction rewrites the transcript | session metadata | **Yes** + snapshot (§D) |
| `SessionEnd` | Session ending / teardown | `reason` | **Yes** + sweep (§D) |

### B. Tailed content lines (`source:"tail"` → `events.jsonl`)

Where the **verbatim model deliberation** lives — the data no hook payload contains. On
each "Yes" hook above, `tailer.pull_all` reads only the bytes appended since the last saved
byte-offset and emits one envelope per **complete** line (a trailing partial line is held
back until the next pull). `raw` is the harness's transcript line verbatim: `thinking`
blocks, assistant text, `tool_use` blocks, `toolUseResult`, attachments, with
`uuid`/`parentUuid`/`isSidechain`/`requestId`/`timestamp`/`gitBranch`. Each line is tagged
with `tail_source` and `tail_lineno`. Two sources:

- `tail_source:"transcript.jsonl"` — the main agent's reasoning + tool I/O.
- `tail_source:"subagents/agent-<id>.jsonl"` — **each sub-agent's full internal
  deliberation**, discovered by glob on every pull (picked up within one tool round-trip of
  the sub-agent starting; its `.meta.json` join-key is copied at the sweep).

Offsets persist in `.offsets.json`, so re-pulls never duplicate and the design tolerates the
hook/transcript flush race (#15813) — a line missed on hook *N* ships on hook *N+1*.

### C. Internal marker (`source:"tracecap"` → `events.jsonl`)

- `trace.rewrite_detected` — emitted during a tail when a source's inode changes or it
  shrinks below the saved offset (compaction/rewrite). Records old/new inode+size, resets
  the offset to 0, and keeps already-shipped lines.

### D. Snapshots & end-of-session sweep (→ `raw/` + `manifest.json`)

- **PreCompact snapshot** — at `PreCompact`, before the harness rewrites the transcript, a
  byte-for-byte copy is written to `raw/precompact/<ts>-transcript.jsonl`.
- **SessionEnd sweep** (`poacher.sweep`) — at `SessionEnd`, after a final tail, every
  persisted artifact is copied verbatim into `raw/`, value-ordered (transcript → subagents +
  `*.meta.json` → `tool-results/*.txt` → plans → `sessions/<pid>.json` → `session-env/` →
  shell-snapshots → backups → `ccr-tip.json` → `CLAUDE.md`). `manifest.json` is written last
  (the "session complete" sentinel) with per-file `sha256`, sizes, counts, and errors.

### E. External planes

- **Plane 2 — Session Event Stream** (`eventstream.py`, a separate process, not in the hook
  path): subscribes to `GET /v1/sessions/{id}/events/stream`, seeds dedup from the history
  endpoint, live-tails, and writes each upstream event to `eventstream.jsonl`. The only
  trace point that reads from an external service rather than local files.
- **Plane 3 — OTel** (toggle, no code of ours): when `CLAUDE_CODE_ENABLE_TELEMETRY=1`, the
  harness pushes verbatim prompts/responses/tool-IO/costs to your OTLP collector. Does
  **not** write to our sink.

## Deploy

```bash
~/.agents/scripts/bootstrap-symlinks.sh    # links hooks + settings into ~/.claude
```

This symlinks `settings/global/claude-settings.json` → `~/.claude/settings.json`, which
registers `trace_entry.py` on `SessionStart, UserPromptSubmit, PreToolUse, PostToolUse,
Notification, Stop, SubagentStop, PreCompact, SessionEnd` (matcher `*`).

### CCR / Claude Code on the web caveat

In the remote (CCR) environment, the launcher reads `~/.claude/launcher-settings.json`,
not `~/.claude/settings.json`. Claude Code **merges** hooks across settings files, so the
symlinked `settings.json` composes with the launcher's hooks. Verify with `claude --debug`
that all nine events fire. If a remote build ignores `~/.claude/settings.json`, **append**
(never overwrite) the `hooks` block from `claude-settings.json` into `launcher-settings.json`.

## Configuration (env)

| Var | Default | Meaning |
|---|---|---|
| `TRACE_ENABLE` | `1` | `0` → entrypoint no-ops immediately |
| `TRACE_DIR` | `~/.claude/traces` | sink root (keep **outside** the repo) |
| `TRACE_REDACT` | `0` | `1` → redact obvious secrets in `raw` (default = true verbatim) |
| `TRACE_MAX_PAYLOAD` | `0` | per-string byte cap; `0` = unlimited |
| `TRACE_POACH_SNAPSHOTS` | `1` | include `shell-snapshots/` in the sweep |
| `TRACE_SNAPSHOT_MAX_BYTES` | `5242880` | skip-with-record for oversize snapshot/backup files |
| `TRACE_HASHCHAIN` | `0` | reserved: opt-in tamper-evident chaining |
| `CLAUDE_HOME` | `~/.claude` | override for testing |

> The sink holds **unredacted** content and may contain secrets. It is created `0700`,
> lives outside the repo, and `traces/` is git-ignored. Treat it as sensitive; a future
> shipper must target a private bucket.

## Plane 2 — Session Event Stream subscriber

Run anywhere with credentials (mirrors `.ccr-tip.json` cursor semantics: seed history,
then live-tail, dedup by event `id`):

```bash
export ANTHROPIC_API_KEY=sk-...
export TRACE_SESSION_ID=<session-id>          # or CLAUDE_CODE_SESSION_ID
python3 tracecap/tracecap/eventstream.py    # → $TRACE_DIR/<id>/eventstream.jsonl
```

No-ops cleanly if the key or session id is absent. Requires a Managed-Agents session.

## Plane 3 — OTel push (opt-in)

Off by default (enabling it turns on telemetry globally). To push verbatim prompts/
responses to your own collector, add to `~/.claude/settings.json` `env` (or export):

```
CLAUDE_CODE_ENABLE_TELEMETRY=1
OTEL_LOGS_EXPORTER=otlp
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
OTEL_LOG_USER_PROMPTS=1
OTEL_LOG_ASSISTANT_RESPONSES=1
```

OTel-on-the-web has had flush gaps; verify events actually arrive in your remote env.

## Guarantees & known edge cases

- **Never blocks.** Any error → `exit 0`, no stdout decision fields; can't deny a tool,
  block a prompt, or stop the agent.
- **Concurrency.** One `events.jsonl` guarded by `flock`; lock contention falls back to a
  per-pid spill file merged at SessionEnd — the hook never hangs.
- **Flush race (#15813).** A hook can fire before its transcript line is on disk; the
  offset tailer is idempotent and catches it on the next firing, with the sweep as backstop.
- **Compaction/rewrite.** Inode/size shrink → offset reset + `trace.rewrite_detected`
  marker; `PreCompact` pre-snapshots the transcript first so no bytes are lost.
- **Hardlinked tool-results** are copied as content, so the sink is self-contained.

## Test

```bash
tracecap/tracecap/tests/run_tests.sh
```

Covers verbatim envelope, partial-line tailing + resume, sub-agent discovery, 20-way
concurrency, rewrite detection, the full sweep + manifest sha256, and the non-blocking
contract — all against a throwaway `TRACE_DIR`/`CLAUDE_HOME`.
