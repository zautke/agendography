# TRC-003 Orchestrator Decisions (2026-07-07)

Recorded after the TRC-003 Overseer gate (overall PASS, cutover GO). Author: Orchestrator (Claude).

## D1 — Phase 3 = COMPLETE with cutover (A0_7) deliberately DEFERRED to post-UAT

Gate items 1–4, 6, 7 PASS (independently re-verified by the Overseer, incl. E2E 14–42ms reproduced). Item 5 SPLIT (traces PASS, metrics FAIL — see D2).

**Cutover decision: GO is confirmed SAFE, but HELD until after Phase 6 (UAT), not executed now.** Rationale:
- The PRIMARY OBJECTIVE ("tracecap fully functional, reporting to the dashboard") is ALREADY MET in the dual-run state: tracecap is live-capturing every session, parity 3/3 vs legacy, feeding the dashboard SSE stream in <45ms. Cutover does not add functionality — it only decommissions the legacy `trace-hook.py` path.
- Removing the working legacy safety net immediately before the adversarial review (TRC-004), hard quality gate (TRC-005), and as-user UAT (TRC-006) — the exact phases that will stress-test capture hardest — is premature. Dual-run lets reviewers/personas cross-validate the two sinks; if any tracecap edge-case surfaces under stress, legacy is still capturing.
- The tracedeck UX is already designed for dual-run (session list carries a tracecap-vs-legacy sink badge; "both coexist during hook dual-run, never merged silently").
- Cutover is the one genuinely hard-to-reverse step. It becomes the FINAL action, executed only after Phase 6 SHIP sign-off confirms tracecap is trustworthy in real use. Rollback script (`rollback-cutover.py`) is ready either way.

Net: A0_1..A0_6 done; A0_7 sequenced last by design. This refines the plan's "cutover in Phase 3" for defense-in-depth; the Overseer's GO means it's safe whenever we choose.

## D2 — Named P1 carried into Phase 4: OTel metrics not populated

The Overseer found (independently, worse than the build agents disclosed): **0 of 8 `claude_code_*` metrics exist in Prometheus.** OTLP receiver accepts 26 points but the collector→Prometheus exporter shows 66 failed sends — metric points dropped in-flight inside the otel-lgtm collector pipeline. This is a FUNCTIONAL failure, distinct from the previously-disclosed "6 of 8 PromQL names pattern-derived" naming caveat.

- Traces are UNAFFECTED and fully working (Tempo has the spans; trace dashboard + iframe render). The user's PRD emphasis ("Grafana live-feeding all Claude Code OTel **traces**") is met.
- The metrics dashboard is supplementary and currently empty.
- Assigned to TRC-004 Performance + Correctness reviewers (collector pipeline / exporter config is their lens). Do not fold into the naming caveat — it is a P1 defect with a fix wave, not an acceptable gap.

## D3 — Privacy: committed dev fixtures are real session traces

`apps/tracedeck/server/test/fixtures/legacy/*` are verbatim real legacy session traces (may contain tool I/O, paths). Committed on the local unpushed `feat/tracedeck` branch. TRC-004 Security & Privacy Reviewer to decide sanitization/gitignore before any push.
