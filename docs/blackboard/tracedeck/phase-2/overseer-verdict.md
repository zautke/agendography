# TRC-002 Overseer Verdict — Phase 2 Gate (tracedeck V1)

Reviewer: The Overseer (independent, skeptical gate — the Lead Architect's integration in `architecture.md` does not bind this verdict).
Date: 2026-07-07. Method: read every phase-2 deliverable plus `phase-1/overseer-verdict.md`, then independently re-read the actual tracecap/legacy source on disk (`writer.py`, `trace_entry.py`, `schema.py`, `tailer.py`, `poacher.py`, `discover.py`, `eventstream.py`, `config.py`, `tests/test_tracecap.py`, `tests/run_tests.sh`, `trace-capture/lib/lock.py`), checked `~/.claude/settings.json`'s symlink status directly (bash `ls -la` + PowerShell `Get-Item`), read live SSoT `claude-settings.json`, ran `git status` on `.agents`, and spot-checked worked examples against real on-disk session data (`C:\Users\me\.claude-traces\dd5c43dc-3158-4d91-bacc-24a1457ba1fa\{events,control}.jsonl`, `manifest.json`).

## Overall verdict: FAIL — one blocking, required fix before Phase 3 may start

Six of seven gate areas hold up cleanly under adversarial re-verification, several of them exceptionally precisely (line-number-exact against real source). But independent verification of gate item 5's binding constraint #1 ("lineage is a JOIN") turned up a load-bearing factual error: the join target the contract names, `manifest.json.sources[tail_source]`, **does not exist in tracecap's actual code**. This is not a nitpick — it is the mechanism by which the dashboard's first-class subagent-lineage feature is supposed to work for the primary (tracecap) sink, and as frozen it would cause Phase 3's adapter.ts to silently produce null lineage for every tracecap-sourced subagent event. This must be corrected (or the gap explicitly owned and scoped) before Phase 3 build roles start, per gate item 5 and gate item 2.

## Gate items

### 1. ADR set signed + coherent — PASS

`ADR-capture-port.md`'s file:line remediation table was checked claim-by-claim against the real source and is exact:
- `writer.py:14` unconditional `import fcntl` — confirmed, exact line.
- `writer.py:43` `os.chmod(self.dir, 0o700)` inside `contextlib.suppress(OSError)` — confirmed, exact line.
- `writer.py:54` `fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)` inside `Sink.lock()`'s retry loop — confirmed, exact line.
- `writer.py:57-58` `except OSError: time.sleep(delay)` retry — confirmed, exact lines, and the ADR's claim that porting the primitive requires no change to this loop is architecturally correct (both `fcntl.flock` and the proposed `msvcrt.locking` raise `OSError` on contention).
- `writer.py:63` `fcntl.flock(fd, fcntl.LOCK_UN)` in the `finally` — confirmed, exact line.
- `discover.py:21` `encode_cwd()` — confirmed exact line and exact current buggy behavior.

The msvcrt/fcntl branch pattern is real and portable: `trace-capture/lib/lock.py:26-31` (legacy's proven lock, live on this host) does exactly the `try: import fcntl / except ImportError: import msvcrt` branch the ADR cites, with `msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)` at offset 0, non-blocking, `OSError` on failure — this is the standard stdlib pattern for Windows byte-range locking and it maps 1:1 onto `writer.py`'s `Sink.lock()` API (`yield acquired: bool`, `OSError`-based retry). Porting this primitive into `writer.py` genuinely requires no change to the surrounding retry/`finally` logic. Verified, not hand-waved.

The `encode_cwd` bug is real, independently reproduced: for `cwd = C:\Users\me\.agents`, current logic (`cwd.replace(os.sep, "-")`) yields `C:-Users-me-.agents`, but `ls C:\Users\me\.claude\projects` shows the real directory is `C--Users-me--agents`. The proposed fix (replace every char not in `[A-Za-z0-9_-]` with `-`) was hand-traced against the literal string and produces `C--Users-me--agents` exactly — confirmed correct against real data, not just plausible.

`ADR-hook-migration.md` and `capture-test-plan.md` are equally precise: `trace_entry.py:44-47`'s `except Exception: return 0` package-import guard and lines `82-84`'s outer guard are both exact-line-confirmed; the 9-event docstring vs. 7-event `TAIL_EVENTS` vs. 10-event live wiring claims all check out against direct reads of `trace_entry.py` and the live `claude-settings.json` (which today has exactly the 10 hook entries listed, in the same order, and — confirmed by direct read — **no top-level `env` block yet**, matching `otel-env-matrix.md`'s claim precisely).

`ADR-grafana.md` is internally consistent, ports match `env-ssot.md` exactly, and its provisioning-path claim is sourced to a specific upstream Dockerfile fetch (not independently re-verified by me, but properly dated/cited, consistent with the program's primary-source discipline elsewhere).

### 2. Contracts frozen with worked examples — FAIL (one blocking defect)

`adapter-schema.md` has a real, strict Zod `DashEvent` schema, field mappings for both the tracecap and legacy envelopes, and 5 worked examples. I spot-checked three against the real session `dd5c43dc-3158-4d91-bacc-24a1457ba1fa`:
- Worked example 3.1 (`events.jsonl` line 1, marker/reconcile): byte-for-byte identical to the real file's line 1.
- Worked example 3.3 (`control.jsonl` lines 700/701, Pre/PostToolUse pair, `seq:1978/1979`): confirmed identical (`tool_name`, `tool_use_id`, `tool_response.file.content`, `duration_ms` all match verbatim).
- Worked example 3.5 (`control.jsonl` line 3473, SessionEnd, `seq:9187`): confirmed identical.
This part of the contract is genuinely grounded in real data, not assumption — excellent work.

**However:** `adapter-schema.md` §0 finding 4 and the field-mapping table (§2, `tail_source` row) both claim tracecap's subagent lineage (`agent_id`/`spawn_depth`/`parent_tool_use_id`) is recoverable by the adapter joining `manifest.json.sources[tail_source]`, "confirmed by reading this session's tracecap-shaped manifest structure." I read `poacher.py`'s `sweep()` function directly (the only code that writes tracecap's `manifest.json`, lines 152-164): its keys are `v, session_id, claude_code_version, entrypoint, pid, captured_at, session_end_reason, cwd, counts, files, errors`. **There is no `sources` key, and no `seq` key, in tracecap's manifest.json.** I then grepped the entire `tracecap` package for `spawn_depth`, `agent_id`, `parent_tool_use_id`, `agentId` — **zero matches, anywhere in the codebase.** The only place a `sources` map exists in tracecap is `.offsets.json` (`writer.py`'s `load_state()`/`save_state()`, populated by `tailer.py:37,73,79,107-112`), and that map holds only `{offset, inode, size, lineno}` — file-tailing bookkeeping, not agent lineage.

I then read the actual manifest.json for session `dd5c43dc-...` that the architect cites as evidence: it has `schema_version`, `seq`, and a `sources` map whose entries carry exactly `{kind, path, offset, lines, ..., agent_id, parent_tool_use_id, spawn_depth}` — but this session lives under `C:\Users\me\.claude-traces\` (`TRACE_ROOT`, the **legacy** trace-capture sink), not `C:\Users\me\.claude\traces\` (`TRACE_DIR`, tracecap's sink, confirmed empty). **The architect's "tracecap-shaped manifest structure" is actually the legacy system's manifest structure.** The two systems' manifests are not "structurally similar" as `sse-protocol.md` §6 also claims ("legacy sessions have their own, structurally similar file — same `schema_version`/`seq`/`sources` shape") — legacy has this shape; tracecap, per direct source read, does not.

**Impact:** as frozen, Phase 3's `S_3` (adapter.ts) task is directed to "join lineage from `manifest.json.sources[tail_source]`" for the tracecap sink (`architecture.md` §3 constraint #1, `task-dag.md` `S_3`). That key path does not exist. Every tracecap-sourced subagent event would silently resolve to null lineage — precisely the feature `ux-plan.md` builds `AgentLanes`/Task-cards/subagent nesting on top of, and which `adapter-schema.md`'s own preamble calls "the plan's explicit first-class requirement." This is exactly the kind of defect the Overseer gate exists to catch before six build roles start coding against it.

`sse-protocol.md` itself (catch-up semantics, `id:` format, path-traversal guard, reconnect) is sound and was checked against the adapter-schema.md findings it depends on — no independent defect found there.

### 3. Task DAG executable + sized for 6 build roles — PASS (structure), with a note

Parallel structure (A0/S/G day-1, F gated only on the frozen contract, worktree isolation) is sound and matches the plan's roster. The hook-cutover gate is correctly placed: `A0_6` (3/3 parity) → `HookGate` → `A0_7` (cutover), and no other lane touches the `hooks` block — confirmed against the live `claude-settings.json`, where the 10 hook entries are the only thing in the `hooks` key and nothing else in the file overlaps. `F` is correctly unblocked by the frozen contract per its own terms. The one caveat: `S_3`'s task description explicitly cites "3 binding constraints, architecture.md §3 items 1-3" — item 1 is the defective lineage-join constraint above, so `S_3` as currently scoped will build the wrong thing unless corrected first.

### 4. .env SSoT complete — PASS

All 9 keys enumerated, all ports (`14550, 14551, 12300, 14317, 14318`) confirmed >10000. Grepped the entire `.agents` repo for all 5 port numbers outside the phase-2 docs themselves — zero collisions found. The "9-key count" reconciles arithmetically (5 ports + 2 paths + 2 UIDs = 9) even though the prose summary phrasing ("5 ports/UIDs + 2 fixed UIDs + 2 paths") is momentarily confusing on a re-read — a wording nit, not a factual error. Consumers are named for every key. `TRACE_DIR`/`TRACE_ROOT` are confirmed distinct in both `env-ssot.md` and by direct read of `tracecap/config.py` (default `~/.claude/traces`) vs. the legacy config (default `~/.claude-traces`, per ADR-hook-migration's own cross-check) — no accidental overlap.

### 5. The 7 binding integration constraints — 3 CONFIRMED, 1 FAILS, 3 not independently re-derived here

- **#1 lineage-is-a-join: FAILS.** See gate item 2 above — the named join target does not exist in tracecap's source.
- **#2 dual-file global-seq: CONFIRMED.** Real data check: `control.jsonl`'s SessionEnd is `seq:9187` (line 3473) and `manifest.json`'s (legacy) high-water `seq` is `9208`, with `events.jsonl` (5735 lines) + `control.jsonl` (3473 lines) = 9208 total — consistent with one counter spanning both files, not two independent per-file counters.
- **#6 tracecap-inert-on-Windows: CONFIRMED.** Direct read: `writer.py:14` does unconditional `import fcntl`; `trace_entry.py:44-47` wraps the `from tracecap import ...` in `except Exception: return 0`. An `ImportError` at that import line is caught by exactly this clause. Fail-open, zero-signal, confirmed exactly as described.
- **#7 test-harness-not-pytest: CONFIRMED.** Direct read of `test_tracecap.py`: all 7 test functions (`test_envelope_verbatim, test_tailer, test_subagent_discovery, test_concurrency, test_rewrite, test_sweep, test_non_block`) take a positional `tmp: pathlib.Path` argument, supplied by `main()` via `tempfile.TemporaryDirectory()` (lines 226-238, confirmed). `run_tests.sh` confirms `exec python3 "$DIR/test_tracecap.py"` — no pytest anywhere. Pytest would indeed fail collection on a bare `tmp` fixture name (pytest ships `tmp_path`/`tmpdir`, not `tmp`).
- **#3 (raw not uniformly typed) and #4 (SSE id sink-prefix)** were verified indirectly via the same worked-example spot-checks in gate item 2 (the `rec:"control"` object-vs-`rec:"line"` string distinction is real in the sampled data) — not independently re-derived beyond that.
- **#5 (tracedeck tailer never touches `.offsets.json`)** is a forward-looking design ruling, not a fact about existing code, so it isn't something to "confirm" against current source — it reads as sound given `writer.py`'s actual `.offsets.json` read/write pattern (`load_state`/`save_state`), which is exclusively used by tracecap itself today.

### Refutation attempts

- **(a) Symlink claim: did NOT refute — confirmed true.** `ls -la /c/Users/me/.claude/settings.json` shows `lrwxrwxrwx ... -> /c/Users/me/.agents/settings/global/claude-settings.json`; PowerShell `Get-Item` independently confirms `LinkType: SymbolicLink`, `Target: C:\Users\me\.agents\settings\global\claude-settings.json`. The architecture.md §4 ruling that rests on this (no second sync step needed) stands.
- **(b) Decoupling ruling (OTel env vs. hook cutover): did NOT refute.** The live SSoT file currently has a `hooks` key and no `env` key at all — they are genuinely separate top-level JSON keys with no code-level interaction; adding one does not touch the other. No hidden coupling found.
- **(c) Port collisions / missing .env values: did NOT refute.** Grepped the full `.agents` repo for all 5 port numbers — no collisions outside the phase-2 docs. No obviously-missing config value found (Claude Code's own OTel toggles are correctly scoped outside `.env` per the documented, justified exception).
- **(d) Single-Hono-server Occam claim: did NOT refute.** The dev-mode Vite-proxy fork is standard, minimal, well-precedented tooling shape, not hidden complexity; the production topology is genuinely one process.
- **(e) Double-capture "tens of ms" cost: did NOT refute, but not fully defensible either — appropriately flagged as such.** The document itself asks the Live-Capture Sentinel to measure actual wall-clock latency during DUAL-RUN rather than asserting the estimate as fact — this is honest hedging, not hand-waving, so I did not treat it as a failing item.
- **Strongest refutation found (not on the original list): the lineage-join claim in gate item 5 / gate item 2.** This one held, and it is the standout finding of this gate — a claim stated as "confirmed by reading" turned out, on independent re-read of the same real session's manifest, to be reading the wrong system's manifest.

### Phase-1 carried risks

- **#53954 degradation as expected-not-bug:** documented consistently across `ADR-grafana.md`, `grafana-dashboards-plan.md` §(b), and `task-dag.md` gate item 5. PASS.
- **Plane-2 eventstream:** Phase 1 left this explicitly "unverified" (`unknowns.md` #5). Phase 2 actually resolved it — `adapter-schema.md` states a full read of `eventstream.py` was performed (confirmed independently: I read the same file; it's a standalone SSE-tee script, `phase: history|live`, no `session_id`/`seq`/`ts` of its own) and documents a real mapping (§2b) plus the `stream:<lineNo>` SSE sub-namespace (`sse-protocol.md` §2-3). This is better than "still flagged unverified" — it is now source-verified. PASS (upgraded).
- **Offset-ownership:** resolved cleanly and convergently — `ADR-capture-port.md` §3 and `sse-protocol.md` §4 independently reach the identical ruling (tracedeck never opens `.offsets.json`), consistent with the real `writer.py`/`tailer.py` read/write pattern I traced directly. PASS.

## Required fixes before Phase 3

1. **Blocking.** Correct `adapter-schema.md` §0 finding 4 and the `tail_source` mapping row, and `architecture.md` §3 constraint #1: tracecap currently has **no** subagent lineage data anywhere in its envelope, `.offsets.json` state, or `manifest.json` — the `manifest.json.sources[tail_source]` join target does not exist. The Lead Architect and Stream Contract Architect must decide and document one of: (i) ship V1 with null lineage for tracecap-sink subagent events, explicitly disclosed as a known gap (legacy sink is unaffected — it already threads lineage inline per-line); or (ii) add a small, explicitly-scoped Phase 3 task for tracecap to expose lineage (e.g., parsing the `agent-*.meta.json` sidecar files `poacher.py`'s sweep already globs verbatim, which do exist on disk per the test fixture, but currently carry `{agentType, toolUseId}`, not `{agent_id, spawn_depth, parent_tool_use_id}` — `spawn_depth` in particular is not derivable from anything currently written by tracecap and would need new tracking). Either path is fine; shipping `S_3` against the current, false claim is not.
2. **Non-blocking, minor.** Fix `sse-protocol.md` §6's manifest claim ("legacy sessions have their own, structurally similar file — same `schema_version`/`seq`/`sources` shape") — this has it backwards; only legacy has that shape today.
3. **Non-blocking, cosmetic.** `env-ssot.md` §5's key-count prose ("5 ports/UIDs + 2 fixed UIDs + 2 paths") double-counts the word "UIDs" in a confusing way; the enumerated list is correct (9 total) and needs no numeric change, just a clearer sentence.

No other changes required. Phase 3 may proceed once required fix #1 is applied and the corrected constraint is re-checked against `task-dag.md`'s `S_3` task description.

---

## Re-gate 2026-07-07 — verifying the lineage fix

Re-read `architecture.md` §3 item 1, `task-dag.md` (new `A0_3b`), `adapter-schema.md` §0 finding 4, `sse-protocol.md` §6, and `env-ssot.md` §5. Independently re-verified the corrected mechanism against source not previously read in the original gate: `trace-capture/lib/watchset.py`, and live `.meta.json` sidecar files on this host.

**Fix verdict: PASS.**

- **Mechanism is technically real, not hand-waved.** `architecture.md` now claims tracecap's own `_agent_id_from`-equivalent should mirror `trace-capture/lib/watchset.py:63-66` — I read that exact range: `_agent_id_from(path)` strips `agent-` off `path.stem`, precisely as cited. The claimed default-spawn-depth fallback ("default 1 when absent, matching legacy's own fallback exactly, `watchset.py:120`") is exact: line 120 is literally `spawn_depth=int(meta.get("spawnDepth", 1) or 1)`. Line 119 confirms `parent_tool_use_id=meta.get("toolUseId")`. Both citations are line-number-exact, not approximate.
- **The data source genuinely exists on disk.** I searched `~/.claude/projects/**` directly: 258 real `agent-*.meta.json` sidecar files exist today, 168 of them (65%) carry `spawnDepth` (consistent with the doc's "most... additionally carry spawnDepth" claim — a real majority, not all). The doc's specific cited example, `agent-a025f92d748486a46.meta.json`, matches byte-for-byte against the real file on disk (`{"agentType":"general-purpose","description":"Curate KB: document cerberus MCP system","toolUseId":"toolu_01HJofVHcpg55xuUnF7AVACG"}`) — the abbreviated quote in the doc is a truncation of this exact real content, not a fabrication.
- **`poacher.py` already touches these sidecars, confirmed in the original gate:** `_glob_files` globs `*` (not `*.jsonl`) under `subagents/`, so `.meta.json` files are already swept into `raw/subagents/` — the new mechanism additionally reads the *live* sidecar at tail-time (not the swept copy), which is architecturally sound since both files sit side-by-side in the live `subagents/` directory before `SessionEnd`, as directly observed.
- **Parity-gate dependency correctly stated.** `task-dag.md`'s chain is now `A0_1 → A0_2 → A0_3 → A0_3b → A0_4 → A0_5 → A0_6 → A0_7`, and `A0_6` explicitly reads "diff INCL. lineage-field parity ... cannot pass without A0_3b." This is the correct placement — parity can't compare fields tracecap doesn't yet emit.
- **No new inconsistency across the three docs.** `architecture.md` §3 item 1, `adapter-schema.md` §0 finding 4, and `task-dag.md`'s `A0_3b`/`A0_6` all describe the identical mechanism (filename→`agent_id`, sidecar→`spawn_depth`/`parent_tool_use_id`, default depth 1) with no contradiction. Items 2 through 7 of `architecture.md` §3 are untouched (confirmed by re-reading lines 104-109) — the edit is precisely scoped, no collateral drift. `S_3`'s task description in `task-dag.md` still references "items 1-3," which is fine since item 1 itself was corrected in place, not renumbered.
- **The residual edge case (sidecar not yet written when tailer first pulls the `.jsonl`) is honestly disclosed**, not hidden, and is consistent with the same tolerant-retry philosophy already governing the `#15813` partial-line race elsewhere in `tailer.py`.

**Minor non-blocking fixes from the original verdict — both confirmed applied:**
1. `sse-protocol.md` §6's manifest route entry now correctly states the two sinks' manifests are NOT structurally similar, with tracecap's actual shape (`v, session_id, claude_code_version, ..., counts, files, errors`, no `sources`/`seq`) stated accurately against `poacher.py`.
2. `env-ssot.md` §5's key-count sentence was reworded to remove the confusing double-mention of "UIDs"; the arithmetic (5 ports + 2 paths + 2 UIDs = 9) is unchanged and was never wrong.

## Overall Phase-2 verdict: PASS — Phase 3 unblocked

All gate items now PASS. The one blocking defect from the original gate (constraint #1, tracecap lineage) has been corrected with a mechanism verified against real, on-host data and real legacy source (`watchset.py`) — not merely re-asserted. No new defects introduced by the fix. Phase 3 (TRC-003) may proceed.
