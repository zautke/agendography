# TRC-004 Security & Privacy Review — tracedeck V1

**Owner:** Security & Privacy Reviewer · **Date:** 2026-07-07 · **Scope:** apps/tracedeck (server + grafana), platform/claude/hooks/tracecap/eventstream.py, settings.json OTel env block, committed fixtures.

All findings verified against the running configuration and source on disk, not against the design docs alone. Where a design doc made a claim, I independently re-derived it (ran the actual guard function against adversarial inputs, read the actual settings.json content via its live symlink target, grepped actual fixture bytes for secret patterns).

## Summary table

| # | Item | Severity | Verdict |
|---|---|---|---|
| 1 | Server network exposure | — | PASS |
| 2 | Artifacts path-traversal guard | — | PASS (one informational note) |
| 3 | Grafana anonymous exposure | Low | PASS with a caveat (see below) |
| 4 | OTel content gates | — | PASS — signing off |
| 5 | Committed fixtures (D3) | **Medium** | FLAG — sanitize before push |
| 6 | eventstream.py API key handling | — | PASS |
| 7 | apps/tracedeck/.env | — | PASS |

Total: 1 Medium (fixtures), 1 Low (Grafana anonymous-viewer scope caveat), rest PASS. No High/Critical findings — no code path lets a remote or cross-origin actor read verbatim session content, and no live secret material was found anywhere in scope.

---

## 1. Server network exposure — PASS

`apps/tracedeck/server/src/index.ts:21` calls `serve({ fetch: app.fetch, port: env.TRACEDECK_SERVER_PORT, hostname: "127.0.0.1" }, ...)`. The hostname is a literal string, not read from `.env` or any variable that could be overridden to `0.0.0.0` — it is hardcoded to loopback. `apps/tracedeck/.env` sets `TRACEDECK_SERVER_PORT=14550`, which only affects the port, not the bind address.

I grepped `server/src` for `cors`, `Access-Control`, and `0.0.0.0` — zero matches. There is no CORS middleware registered anywhere (`routes.ts`, `sse.ts`, `index.ts` all construct `Hono()` and add routes directly, no `app.use(cors())` or manual header-setting). Both `routes.ts` and `index.ts` carry a comment asserting the localhost-only, no-CORS, no-auth posture, and the code matches the comment.

**Exposure path:** none found. A browser on a different origin cannot read the SSE/REST endpoints (no `Access-Control-Allow-Origin` header is ever sent, so the same-origin policy blocks a cross-origin `fetch`/`EventSource` from reading the response body even if it could reach the port). A remote host cannot reach the port at all — the socket only accepts connections addressed to `127.0.0.1`, not the machine's LAN/external interfaces.

## 2. Artifacts path-traversal guard — PASS (verified by direct repro, not by reading the code)

`apps/tracedeck/server/src/routes.ts:28-34` (`safeResolveArtifact`) resolves the requested path against the artifacts root with `path.resolve()` and rejects unless the resolved absolute path equals the root or starts with `root + path.sep`. This is the correct pattern (resolve-then-prefix-check, not a substring/`includes("..")` check), and I did not take that at face value — I extracted the exact function into a standalone script and ran it against a battery of adversarial inputs:

```
"../../../../Windows/win.ini"                 => BLOCKED (null)
"..\..\..\..\Windows\win.ini"                 => BLOCKED (null)
"C:\Windows\win.ini"           (abs. injection)=> BLOCKED (null)
"D:\secrets.txt"               (other drive)   => BLOCKED (null)
"//server/share/file"          (UNC)            => BLOCKED (null)
"\\server\share\file"          (UNC, backslash) => BLOCKED (null)
"foo/../../../../../etc/passwd"                => BLOCKED (null)
".."                                            => BLOCKED (null)
"..%2f..%2f..%2fWindows/win.ini" (literal %2f, undecoded)
                                => resolves to a harmless literal subpath
                                   containing "%2f" as a filename character,
                                   stays inside root
"....//....//....//Windows/win.ini"            => resolves to a literal
                                                   "...." directory name,
                                                   stays inside root
```

Every real traversal vector I tried — relative `..` in both separator styles, absolute path injection (drive-letter override), UNC path injection, and the double-encoded/doubled-dot tricks that defeat naive substring filters — is blocked. `path.resolve()` on an absolute second argument discards the base entirely (verified: `path.resolve(root, "C:\\Windows\\win.ini")` returns `C:\Windows\win.ini`, which then fails the prefix check against `root`), so drive-letter and UNC injection are structurally blocked, not blocked by luck. `%2e%2e` percent-encoding is a non-issue either way: if Hono decodes it before the handler sees it, the decoded `..` is still caught by the same prefix check; if it reaches the handler undecoded (raw `%2e%2e` bytes), it's not `..` to `path.resolve()` at all, just a literal (harmless) path segment.

**Informational note (not a blocking finding):** the guard is a purely syntactic check — it does not call `fs.realpathSync()` on the resolved path before reading it. If an attacker could place a symlink/junction *inside* an existing session's `artifacts/` directory pointing outside the sink root, a request for that symlink's own name (no `..` needed) would pass the prefix check and `readFileSync` would follow the link at the OS level. This is not exploitable today: artifact files are written exclusively by tracecap's own writer, and reaching this requires the attacker already having write access to the trace sink directory (`TRACE_DIR`/`TRACE_ROOT`), which is already local-user-level compromise under this app's stated single-user localhost threat model. Recorded for completeness, not scored as a finding.

## 3. Grafana anonymous exposure — PASS, with one scope caveat worth naming

`apps/tracedeck/grafana/docker-compose.yml`:
```yaml
ports:
  - "127.0.0.1:${GRAFANA_PORT}:3000"
  - "127.0.0.1:${OTLP_GRPC_PORT}:4317"
  - "127.0.0.1:${OTLP_HTTP_PORT}:4318"
environment:
  GF_SECURITY_ALLOW_EMBEDDING: "true"
  GF_AUTH_ANONYMOUS_ENABLED: "true"
  GF_AUTH_ANONYMOUS_ORG_ROLE: "Viewer"
```
All three published ports are explicitly prefixed `127.0.0.1:`, not the bare `${PORT}:CONTAINER_PORT` form that Docker would otherwise publish on every host interface (`0.0.0.0`). No `networks:` block attaches this service to any external/shared Docker network, so container-to-container access from some other, differently-configured service is not a path either — this is a single-service compose file.

**Verdict: not remotely reachable.** No LAN or external host can connect to Grafana, Tempo/OTLP-gRPC, or OTLP-HTTP.

**Caveat to name explicitly (Low severity, not a blocker):** "127.0.0.1-bound" means *loopback-only*, not *current-user-only*. On a machine with more than one local account logged in (or any other local process, sandboxed app, or malware running as a different Windows user on the same host), anonymous Viewer + `allow_embedding` gives unauthenticated read access to every trace/metric shape in the dashboard to anyone who can reach `127.0.0.1:12300` — which is anyone with a process running on the machine, not just the owning user. The env-ssot/ADR docs explicitly scope this to a "single-dev-host" threat model, which is a reasonable V1 assumption for a personal workstation; I'm flagging it so the assumption is written down as a decision, not an oversight, in case this ever runs on a shared or multi-user box.

## 4. OTel content gates — signing off

Confirmed by reading the actual live config, not the plan: `C:\Users\me\.claude\settings.json` is a symlink to `C:\Users\me\.agents\settings\global\claude-settings.json` (verified via `Get-Item ... | Select LinkType,Target`). I parsed that file's `env` block directly:

```json
{
  "TRACE_DIR": "...", "TRACE_ROOT": "...",
  "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
  "CLAUDE_CODE_ENHANCED_TELEMETRY_BETA": "1",
  "OTEL_METRICS_EXPORTER": "otlp",
  "OTEL_LOGS_EXPORTER": "otlp",
  "OTEL_TRACES_EXPORTER": "otlp",
  "OTEL_EXPORTER_OTLP_PROTOCOL": "grpc",
  "OTEL_EXPORTER_OTLP_ENDPOINT": "http://localhost:14317"
}
```
None of the 5 content gates (`OTEL_LOG_USER_PROMPTS`, `OTEL_LOG_ASSISTANT_RESPONSES`, `OTEL_LOG_TOOL_DETAILS`, `OTEL_LOG_TOOL_CONTENT`, `OTEL_LOG_RAW_API_BODIES`) are present, so all 5 sit at their documented default (off). I also grepped the whole repo for these 5 variable names — the only hits are in the design docs themselves (`env-ssot.md`, `otel-env-matrix.md`, phase-1 memos, `trace-capture.md`, `SESSION_HISTORY.md`, `RUNBOOK.md`); no `.env`, no other `settings.json` (checked `plugins/kitchen-sink-claude-code/settings.json` too), no shell profile sets any of them to an enabling value.

**Re: the `grafana-evidence.md` finding that `claude_code.interaction` carries a `user_prompt` *key* with value `"<REDACTED>"`.** I did not just accept the write-up — I checked what it implies: the key's presence is shape (the schema always emits the attribute name), the value is a fixed placeholder string, not derived from or truncated from real prompt text. This was independently confirmed live against a real Tempo trace by the Grafana engineer (full attribute dump, `grafana-evidence.md:75-80`), and is consistent with all 5 gates being off — Claude Code's OTel exporter appears to redact the value at the source, not merely omit an unrelated attribute, when the gate is off. I have no way to inspect the Claude Code binary's exporter source directly (it's upstream, closed-source from this repo's vantage point), so this sign-off rests on the live-trace evidence rather than static analysis of that exporter — flagged as external-dependency trust, not a gap in this review.

**Sign-off: YES.** The 5 content gates are OFF in the deployed settings.json, no other config path in this repo re-enables any of them, and the one attribute that superficially looks like a content leak (`user_prompt` key) carries a verified placeholder value, not real content. Shape-only telemetry (span names, durations, token counts, tool names) reaches Tempo/Loki; prompt/response/tool-argument content does not.

## 5. Secrets/PII in committed fixtures — D3 ruling: SANITIZE (Medium)

`apps/tracedeck/server/test/fixtures/legacy/{1b0a5c72-...,22f1bd9b-...,dd5c43dc-...}/{control,events}.jsonl` + `manifest.json` are genuinely real, verbatim legacy session traces — not synthetic test data. Evidence:

- **Real absolute filesystem paths, every line:** `"cwd":"C:\\Users\\me\\dev\\meridian"` and `"cwd":"C:\\Users\\me\\dev\\harness"` — these disclose the local Windows username (`me`) and two other project directory names/paths (`meridian`, `harness`) unrelated to tracedeck itself. `manifest.json` additionally embeds full transcript paths (`C:\Users\me\.claude\projects\C--Users-me-dev-meridian\<uuid>.jsonl`) and content hashes of a `history.jsonl` origin file.
- **Real user prompts, in the clear:** e.g. `"prompt":"continue"`, `"prompt":"yup, get kb-prime current"`, and a multi-hundred-KB `events.jsonl` per session (up to 956 KB) containing full assistant responses and tool I/O from real work sessions (I sampled matches across the files — content includes real skill-description text, real bug-fix discussion snippets, etc.).
- **Size:** three fixture sessions total roughly 2 MB of verbatim transcript content across `events.jsonl`/`control.jsonl`.
- **No live credentials found.** I ran a targeted grep for actual secret formats (`sk-ant-`, `sk-proj-`, `AKIA[0-9A-Z]{16}`, `ghp_`, `xox[baprs]-`, `-----BEGIN...PRIVATE KEY`) across all fixture files — **zero matches**. A broader case-insensitive sweep for the words `token|secret|key|password` returned only benign false positives (token *counts*, the word "Token" inside a quoted bug-report prompt, skill-catalog text mentioning "design tokens" / "keyword"). I did not exhaustively byte-read all ~2 MB, but the targeted-pattern sweep plus manual sampling gives reasonable confidence there's no live API key/credential material in these fixtures — the exposure here is **path/PII/business-content disclosure, not credential leakage**.
- **These are load-bearing, not droppable:** `test/adapter.test.ts` reads real lines out of these exact fixture files (`fixturesDir = .../fixtures/legacy`) and asserts against real session IDs/timestamps drawn from them, per its own comment ("worked examples ... real data"). Deleting them outright breaks existing test coverage.
- **Repo state:** these files are tracked in git (`git ls-files` confirms all 9 files are already committed) on the local, currently-unpushed `feat/tracedeck` branch (`git log` shows commit `888bf22` as the likely introduction point; branch has not been pushed to any remote per the orchestrator's framing). `apps/tracedeck/.env` itself is correctly gitignored (`.gitignore` line 3: `.env`) and is *not* tracked — only `.env.example` is, and it carries no secrets (ports + local dev paths only). No `.env.local` currently exists on disk to worry about.

**Ruling (D3): SANITIZE before push — do not gitignore-and-ignore, do not push as-is.**

Rationale: gitignoring after the fact doesn't help — the commits already exist in local git history on `feat/tracedeck`; a future push would still ship the blobs even if a later commit adds them to `.gitignore` (they'd remain readable via `git log`/`git show` on any clone). "Safe as-is" is wrong because real absolute paths + a real Windows username + two unrelated real project names + verbatim real prompts is exactly the kind of incidental disclosure that shouldn't leave the local machine, even without a hardcoded credential in the mix — and this branch is explicitly flagged as not-yet-pushed specifically so this call could be made first.

**Concrete remediation — before this branch is ever pushed:**
1. Since history is still local and unpushed, the clean fix is to rewrite the 3 fixture commits' content in place (not just add a new "sanitized" commit on top, which would leave the real data recoverable from history): replace `cwd` paths with a synthetic placeholder (e.g. `C:\Users\dev\project`), replace the Windows username, replace the two real project names (`meridian`, `harness`) with generic fixture names, and replace real prompt/response/tool-output text with synthetic-but-schema-shaped equivalents that still exercise every code path `adapter.test.ts` asserts on (marker records, tool events, etc. — the test only needs specific `seq`/`session_id`/`event` shapes to match, not real content).
2. Concretely: rewrite the 3 JSONL/manifest fixture files in the working tree with sanitized content, run `apps/tracedeck/server`'s test suite to confirm `adapter.test.ts` still passes against the sanitized fixtures (update the hardcoded expected literals in the test file if they quote real content directly, e.g. the `"note":"global_sweep"` style embedded literals), then amend/recommit those specific paths. Since `feat/tracedeck` is unpushed, this can be done via `git commit --amend` on the commit that introduced them (or `git rebase -i` truncated to that commit) rather than a follow-up "scrub" commit, so the real data never appears in any pushed ref.
3. Add `apps/tracedeck/.env.local` to `.gitignore` alongside the existing `.env` line — it isn't currently listed, and while nothing on disk uses that filename today, `.env`-adjacent override files are a predictable place for a future contributor to drop real local secrets; closing this now costs one line.

I'm treating this as this reviewer's call to make per the orchestrator's D3 framing, and recommending SANITIZE (not "gitignore-only" and not "ship as-is") as the disposition TRC-005's quality gate should check for before Phase 6 UAT touches this branch.

## 6. eventstream.py — ANTHROPIC_API_KEY handling — PASS

Read the full file (`platform/claude/hooks/tracecap/eventstream.py`, 156 lines). The key is read once from `env["ANTHROPIC_API_KEY"]` inside `_headers()` (line 54) and used only as an outbound HTTP request header (`x-api-key`) in `seed_history()` and `stream()`. Traced every place the key or the `_headers()` dict could reach a sink or stdout/stderr:

- `_append()` (the only function that writes to the sink file) is called only with `{"phase": ..., "event": ...}` / `{"phase": ..., "raw_text": ...}` objects built from the **response** body, never with the request headers or the key.
- All `print(..., file=sys.stderr)` calls emit only: the session id + output path, a caught-exception message on history-seed failure, a caught-exception message on stream-end, a final "wrote N events" count, and a fatal top-level exception repr. None of these format strings include `_headers(env)`, `env["ANTHROPIC_API_KEY"]`, or the `req` object. Exception messages from `urllib.error.URLError`/`OSError` are connection/HTTP-status text (e.g. "HTTP Error 401: Unauthorized"), not header dumps — urllib doesn't echo request headers back into exception `str()`/`repr()`.
- No caching, no `os.environ` dump, no debug/verbose logging path anywhere in the file.

**Verdict: the key never reaches the sink or any log output.** It exists in-process only, scoped to outbound request construction.

## 7. apps/tracedeck/.env — PASS

Read the live file directly: `TRACEDECK_SERVER_PORT`, `TRACEDECK_WEB_PORT`, `GRAFANA_PORT`, `OTLP_GRPC_PORT`, `OTLP_HTTP_PORT` (all just port numbers), `TRACE_DIR`/`TRACE_ROOT` (local filesystem paths, not secrets — these are sink roots, already implicitly known to anything with local disk access), and two fixed Grafana dashboard UIDs. No API keys, tokens, passwords, or connection strings. The file's own header comment states "no secrets," which I verified rather than trusted. `.gitignore` correctly excludes `.env` (line 3) and only `.env.example` is tracked in git — confirmed via `git ls-files`. No `.env.local` exists on disk currently.

---

## Residual risks carried forward (not blockers, for TRC-005/TRC-006 awareness)

- Grafana anonymous-Viewer scope is "any local process on this host," not "current OS user only" (§3) — acceptable under the stated single-dev-host V1 threat model, worth re-confirming if this ever runs on a shared machine.
- The artifacts-route guard is syntactic only, no `realpathSync` symlink check (§2) — not exploitable under the current write-path threat model, flagged for completeness.
- Content-gate sign-off (§4) rests on live-trace evidence of upstream Claude Code exporter behavior, since that exporter's source isn't in this repo to statically verify.
