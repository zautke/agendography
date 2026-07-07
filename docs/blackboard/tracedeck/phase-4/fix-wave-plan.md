# TRC-004 → TRC-003 Fix Wave Plan (2026-07-07)

Consolidated + deduped from 4 reviewer findings. Author: Orchestrator. Owner dirs are DISJOINT — no fix agent commits (orchestrator commits at end). No agent touches settings.json except where noted (none this wave).

## Severity roll-up

| ID | Sev | Finding | Owner lane | Fix |
|---|---|---|---|---|
| C1 | CRITICAL | SSE catch-up double-delivery: live event during another session's backlog replay sent twice (same seq/id). sse.ts:56-81 | FIX-SERVER | Dedup at flush by (sink,session,seq); or register liveBuffer per-session after that session's backlog computed. Add a regression test. |
| P1a | P1 | Cold-connect replays fullHistory for EVERY session (3.5s/228MB, grows forever). sse.ts | FIX-SERVER | Bound replay: cap per-session backlog to last MAX_EVENTS (same window as P1b). Full REST-pagination = documented POST-V1. |
| P1b | P1 | Server per-session history unbounded (~450MB, no eviction). sessions.ts:30-31 | FIX-SERVER | Bounded ring per session: mirror client MAX_EVENTS (6000) with `while(len>MAX) shift()` on history + prune seqIndex. |
| M1 | MAJOR | Spill seq=-1 never rewritten → invisible to reconnects (`seq>since` filter). writer.py/poacher.py (Python) + adapter/sessions (server) | FIX-CAPTURE (py) + FIX-SERVER (guard) | Python: merge_spills() assigns real monotonic seq from the session counter, advances .offsets.json. Server: DashEvent.seq `.min(0)` zod guard rejects/flags negatives. |
| M2 | P1 | OTel metrics: Prometheus rejects delta-temporality points (0/8 metrics). ROOT CAUSE CONFIRMED. | FIX-GRAFANA | Add `PROMETHEUS_EXTRA_ARGS: "--enable-feature=otlp-deltatocumulative"` to otel-lgtm service env in docker-compose.yml (image's run-prometheus.sh reads it — zero image edit). Recreate container. VERIFY the 8 claude_code_* metrics now populate + finalize the 6 pattern-derived PromQL names. |
| H1 | HIGH | GrafanaPage.tsx hardcodes GRAFANA_PORT + 2 UIDs (SSoT violation). web/src/routes/GrafanaPage.tsx:1-3 | FIX-GRAFANA | Expose VITE_GRAFANA_PORT / _DASH_METRICS_UID / _DASH_TRACES_UID via Vite loadEnv (vite.config.ts already proves the pattern); read import.meta.env. |
| Med1 | MEDIUM | mockFixtures.ts (504L) + mockStream.ts ship to prod; bootstrap silently falls back to FAKE session data on /api/sessions probe failure (masks real outages). | FIX-GRAFANA (web) | Gate mock behind an explicit dev flag (e.g. import.meta.env.VITE_USE_MOCK); default = show a real connection-error state, never silent fake data. |
| Med2 | MEDIUM | Committed fixtures = real traces (username/paths/prompts, NO credentials). Ruling: SANITIZE. | FIX-SERVER (content) + ORCHESTRATOR (history) | FIX-SERVER: replace server/test/fixtures/legacy/* file CONTENTS with synthetic data preserving the schema shape adapter.test.ts asserts on; tests stay green. ORCHESTRATOR: scrub real blobs from unpushed history before any push. |
| min1 | MINOR | adapter `String(session_id)` coerces null→"undefined". adapter.ts | FIX-SERVER | Guard: reject/skip events with missing session_id rather than coerce. |
| min2 | MINOR | DashEvent.seq missing `.min(0)`. (enabler of M1) | FIX-SERVER | Add `.int().min(0)` — folded into M1. |
| Low1 | LOW | Grafana anon = loopback-only but not current-user-only (shared-machine local accounts). | (accept) | Documented assumption under single-dev-host V1 threat model. No code change. |
| Low2 | LOW | .gitignore covers .env but not .env.local. | FIX-GRAFANA | Add `.env.local` to apps/tracedeck/.gitignore. |

## Lane assignments (disjoint trees)

- **FIX-SERVER** → `apps/tracedeck/server/**` only. C1, P1a, P1b, M1(server guards), min1, min2, Med2(fixture content). Must keep 19 tests green + add regression tests for C1 and P1b. `pnpm --filter server check` clean at end.
- **FIX-CAPTURE** → `platform/claude/hooks/tracecap/**` only. M1 Python spill-seq rewrite. Must keep `python tests/test_tracecap.py` green (add a spill-seq test). MUST NOT break live capture (Sentinel watches). Surgical.
- **FIX-GRAFANA** → `apps/tracedeck/grafana/**` + `apps/tracedeck/web/**` + `apps/tracedeck/.gitignore`. M2, H1, Med1, Low2. VERIFY metrics populate live after the compose change (screenshot/query evidence).

## Deferred to POST-V1 (documented, not this wave)
- Full REST-paginated backlog + SSE-live-only redesign (perf option c) — bounded-window fix covers V1.
- realpathSync symlink check on artifacts (not exploitable under current write model).

## Fix-wave outcome (2026-07-07)
All 3 lanes verified + committed (0a4c7ff). Server 25 tests green (was 19), tracecap suite green + live capture intact, web build clean, metrics now populate (0→claude_code_token_usage_tokens_total present; full 8/8 activity-dependent, confirm in TRC-006). fix-server-notes.md not written (agent ended before notes) — code deliverables verified on disk regardless.

## PRE-PUSH GATE (Med2 history half — MUST run before first push of feat/tracedeck)
Working-tree + tip fixtures are synthetic (0a4c7ff). Real session traces still exist in the blob history of commit 888bf22 (apps/tracedeck/server/test/fixtures/legacy/*). Branch is unpushed + local, so exposure is nil today. Before ANY push: scrub those blobs from history (git filter-repo --path apps/tracedeck/server/test/fixtures --replace-text, or rebase-amend 888bf22 to the synthetic fixtures). This is a hard gate owned by whoever first pushes; TRC-005 must confirm it's satisfied or explicitly deferred-with-no-push.
