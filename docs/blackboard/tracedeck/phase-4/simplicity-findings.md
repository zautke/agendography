# simplicity-findings.md — TRC-004 Simplicity Reviewer (Occam audit)

Author: TRC-004 Simplicity Reviewer. Date 2026-07-07. Scope: `apps/tracedeck/{server,web,grafana,scripts}`, `.env`/`.env.example`, `docs/blackboard/tracedeck/phase-3/rollback-cutover.py`. Read-only against the main checkout; no product code touched.

Baseline reviewed against: `phase-2/architecture.md`, `phase-2/env-ssot.md`, `phase-2/contracts/{adapter-schema.md,sse-protocol.md}`, `phase-3/orchestrator-decisions.md`.

Overall: the server (`server/src/*`, 1590 lines) is genuinely minimal — no split API/static topology, no speculative abstraction layer over the two sinks, adapter is a straight per-field mapping matching the frozen contract with zero extra fields. Findings below are real but narrow: one clear config-duplication violation, one large present-but-unnecessary subsystem, and a few minor items.

## Findings

### F1 — HIGH — Hardcoded Grafana config duplicated outside `.env`, contradicting the SSoT rule
**File:** `apps/tracedeck/web/src/routes/GrafanaPage.tsx:1-3`
```ts
const GRAFANA_PORT = 12300;
const METRICS_UID = "tracedeck-metrics";
const TRACES_UID = "tracedeck-traces";
```
These three values are 3 of the 9 frozen `.env` SSoT keys (`GRAFANA_PORT`, `GRAFANA_DASH_METRICS_UID`, `GRAFANA_DASH_TRACES_UID`, `env-ssot.md` §1/§3), reproduced here as literal constants rather than read from `.env`. The file's own comment acknowledges the duplication and says both places "must be edited together if the .env values ever change" — that is the user's binding rule ("Config SSoT... No hardcoded duplicates") being knowingly violated, not an oversight.

The comment's justification — "Vite has no client-side .env read at request time for an iframe src" — is true only for *runtime* reads; it does not justify a *build-time* hardcode. `apps/tracedeck/web/vite.config.ts:12-14` already proves the correct pattern in the same package: `loadEnv(mode, ENV_DIR, "")` reads `.env` from the shared `ENV_DIR` at config-eval time. The identical mechanism is available to client code via Vite's `VITE_`-prefixed `import.meta.env` build-time inlining — add `VITE_GRAFANA_PORT`, `VITE_GRAFANA_DASH_METRICS_UID`, `VITE_GRAFANA_DASH_TRACES_UID` to `.env`/`.env.example` (or have `vite.config.ts` `define` them from the existing unprefixed keys) and read `import.meta.env.VITE_GRAFANA_PORT` etc. in `GrafanaPage.tsx`. This removes the two-place-edit hazard entirely, with less code than the current comment explaining why it's unavoidable.

**Fix:** replace the 3 literal constants with `import.meta.env.VITE_*` reads (or `vite.config.ts`-level `define`), sourced from `.env`.

### F2 — MEDIUM — 578-line in-browser mock/fallback data subsystem is scaffolding-era code with no present need
**Files:** `apps/tracedeck/web/src/lib/mockFixtures.ts` (504 lines), `apps/tracedeck/web/src/lib/mockStream.ts` (74 lines), wired via `apps/tracedeck/web/src/lib/bootstrap.ts:11-26`.

This is 24% of `web/src` (578 of 2364 lines) — larger than `adapter.ts` and `sessions.ts` combined on the server side. Its own header comment explains its origin: *"Mock-first data source (BUILD instructions): tracedeck's server/tracecap are not live yet"* — i.e. it was built to unblock UI work before Phase 3 shipped a real backend. Per `orchestrator-decisions.md` D1, that condition no longer holds: tracecap is live-capturing, 3/3 parity vs legacy, feeding the real SSE stream end-to-end in 14-45ms, gate items 1-4/6/7 PASS. The present need this subsystem existed to fill is gone.

`bootstrap.ts` still wires it permanently into the production bundle: every page load probes `/api/sessions` with a 1200ms timeout and silently falls back to fully synthetic session data (hardcoded session IDs, fabricated agent lineage, a `setInterval`-driven fake live tail) if the probe fails for *any* reason — server down, port misconfigured, slow cold start, network hiccup. `ConnectionBadge.tsx` does label this state as "mock data" (not deceptively "live"), which mitigates but doesn't eliminate the concern: a real outage now degrades into a full fake-data demo mode rather than a visible error state, and that behavior plus 578 lines of fixture maintenance ships to every future session with no user described a need for it post-cutover.

**Fix:** delete `mockFixtures.ts`/`mockStream.ts` and the fallback branch in `bootstrap.ts` now that the real server/tracecap path is proven (or, if a demo/offline mode is genuinely wanted going forward, gate it behind an explicit dev-only flag rather than an automatic silent fallback on probe failure). If kept temporarily for Phase 5/6 UAT convenience, it should be flagged with a removal date, not left as permanent runtime fallback logic.

### F3 — LOW — `server/src/env.ts` doesn't load 6 of the 9 SSoT keys, inconsistent completeness vs. its own header comment
**File:** `apps/tracedeck/server/src/env.ts`

The file loads `apps/tracedeck/.env` and exposes only `TRACEDECK_SERVER_PORT`, `TRACE_DIR`, `TRACE_ROOT`. That's correct — the server process genuinely doesn't consume `TRACEDECK_WEB_PORT`/`GRAFANA_*`/`OTLP_*` (those belong to Vite and docker-compose respectively) — so this is not a violation on its own. Flagged only because nothing in the codebase centralizes "these 9 keys, this is who reads each one" outside the docs; `env-ssot.md` is the sole source of truth for that mapping and a future reader has no code-level cross-check that all 9 are actually consumed somewhere (F1 shows one place where the mapping silently drifted into a hardcode instead). Not asking for a shared config-loader abstraction — that would itself be the kind of premature generality the rules warn against, given there are only 3 consumers (server, vite.config.ts, docker-compose) and each already reads directly from `.env`. No action required beyond fixing F1.

### F4 — LOW — `.env.example` is a verbatim copy of `.env`, not a template
**Files:** `apps/tracedeck/.env`, `apps/tracedeck/.env.example`

Byte-for-byte identical content (both files read, confirmed same 9 keys/values). This is explicitly intentional and documented (`env-ssot.md` §5: *"this is a local single-dev-host setup, not a secrets-bearing file — no redaction needed"*), and `.gitignore` correctly excludes `.env` but not `.env.example`, so only the `.example` file is ever committed. Not a violation given the documented posture, but worth one line here since a future contributor unfamiliar with that ADR-level justification may "helpfully" try to diverge them — no action needed, just noting the rationale is sound and shouldn't be re-litigated without checking `env-ssot.md` first.

### F5 — INFO — No dead code, no commented-out blocks, no TODO/FIXME markers found
Swept `server/src` and `web/src` for `TODO|FIXME|XXX|@deprecated` and commented-out blocks: zero matches. `pnpm-workspace.yaml` is exactly where `architecture.md` §2 says it should be (`apps/tracedeck/pnpm-workspace.yaml`, scoped to `server`+`web`, no root `.agents` package.json) — the task brief's caution about "the stray relocated pnpm-workspace.yaml" does not correspond to an actual duplicate/misplaced file; only one copy exists, in the correct location.

### F6 — INFO — CLI script (`rollback-cutover.py`) conforms to the user's CLI rules
`docs/blackboard/tracedeck/phase-3/rollback-cutover.py`: shebang present (`#!/usr/bin/env python3`), every switch has short+long form (`-l/--list`, `-r/--restore`, `-n/--dry-run`, `-h/--help`), a `usage()` function exists (lowercase name — cosmetic only, not a violation of substance), and `--restore` takes its value via the flag, not a bare positional argument (confirmed via `argparse` definition, no `add_argument` without a `-`/`--` prefix). No changes needed.

### F7 — INFO — Server-side memory growth is unbounded per session (not a simplicity finding, flagging for the correct reviewer)
`server/src/sessions.ts`: `SessionState.history: DashEvent[]` and `seqIndex: Map<number, unknown>` grow without eviction for the life of the process (unlike the client's `sessionStore.ts`, which caps at `MAX_EVENTS = 6000` via `while (events.length > MAX_EVENTS) events.shift()`). This is a correctness/resource-bound gap, not an abstraction-without-need issue, so it's out of this lens — noting it here only because it's the kind of thing that could get missed between reviewers; recommend the Performance/Correctness reviewer (already tracking D2's metrics-pipeline P1) pick this up too.

## Summary

- **HIGH: 1** (F1 — hardcoded Grafana port/UIDs duplicating `.env`, real config-SSoT violation)
- **MEDIUM: 1** (F2 — 578-line mock/fallback subsystem outlived its bootstrapping purpose, silent fallback masks real outages)
- **LOW: 2** (F3, F4 — both informational-adjacent, no action beyond F1)
- **INFO: 3** (F5 clean sweep, F6 CLI compliant, F7 handoff to Performance/Correctness lens)

No port violations found (all confirmed >10000, all sourced from `.env` except F1's hardcode). No other config-outside-`.env` hardcodes found beyond F1.
