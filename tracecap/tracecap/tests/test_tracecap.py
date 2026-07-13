#!/usr/bin/env python3
"""Stdlib-only verification suite for tracecap. No pytest, runs anywhere.

Exercises the entrypoint as a real subprocess plus the library directly, all
against a throwaway TRACE_DIR / CLAUDE_HOME — never the live session sink.
"""

from __future__ import annotations

import json
import os
import pathlib
import subprocess
import sys
import tempfile

HOOKS_DIR = pathlib.Path(__file__).resolve().parents[2]   # .../platform/claude/hooks
ENTRY = HOOKS_DIR / "trace_entry.py"
sys.path.insert(0, str(HOOKS_DIR))

_failures: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    status = "PASS" if cond else "FAIL"
    print(f"[{status}] {name}" + (f" — {detail}" if detail and not cond else ""))
    if not cond:
        _failures.append(name)


def run_entry(payload: dict, env_extra: dict) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env.update(env_extra)
    return subprocess.run(
        [sys.executable, str(ENTRY)],
        input=json.dumps(payload).encode("utf-8"),
        capture_output=True, env=env, timeout=60,
    )


def read_events(sink_session: pathlib.Path) -> list[dict]:
    p = sink_session / "events.jsonl"
    if not p.exists():
        return []
    return [json.loads(ln) for ln in p.read_text(encoding="utf-8").splitlines() if ln.strip()]


# ---------------------------------------------------------------------------

def test_envelope_verbatim(tmp: pathlib.Path) -> None:
    sid = "sess-env"
    trace_dir = tmp / "traces"
    prompt = "héllo — verbatim ✅ {\"nested\":true}\nsecond line"
    payload = {"session_id": sid, "hook_event_name": "UserPromptSubmit",
               "cwd": "/x", "prompt": prompt}
    cp = run_entry(payload, {"TRACE_DIR": str(trace_dir)})
    evs = read_events(trace_dir / sid)
    hook_evs = [e for e in evs if e["source"] == "hook"]
    check("envelope: exit 0", cp.returncode == 0, str(cp.returncode))
    check("envelope: stdout empty", cp.stdout == b"", repr(cp.stdout))
    check("envelope: one hook line", len(hook_evs) == 1, str(len(hook_evs)))
    check("envelope: verbatim prompt",
          bool(hook_evs) and hook_evs[0]["raw"]["prompt"] == prompt)
    check("envelope: indexed event name",
          bool(hook_evs) and hook_evs[0]["event"] == "UserPromptSubmit")


def test_tailer(tmp: pathlib.Path) -> None:
    sid = "sess-tail"
    trace_dir = tmp / "traces"
    proj = tmp / "proj"
    proj.mkdir(parents=True, exist_ok=True)
    transcript = proj / f"{sid}.jsonl"
    lines = [json.dumps({"type": "assistant", "uuid": f"u{i}"}) for i in range(3)]
    transcript.write_text("\n".join(lines) + "\n" + '{"type":"partial","uuid":"u3"', encoding="utf-8")

    payload = {"session_id": sid, "hook_event_name": "PostToolUse", "cwd": "/x",
               "tool_name": "Bash", "transcript_path": str(transcript)}
    run_entry(payload, {"TRACE_DIR": str(trace_dir)})
    evs = read_events(trace_dir / sid)
    tail = [e for e in evs if e["source"] == "tail"]
    check("tailer: 3 complete lines shipped", len(tail) == 3, str(len(tail)))
    check("tailer: partial held back",
          all(e["raw"].get("type") != "partial" for e in tail))

    # complete the partial line + add one more, then re-run -> resume, no dup
    with open(transcript, "a", encoding="utf-8") as f:
        f.write("}\n" + json.dumps({"type": "assistant", "uuid": "u4"}) + "\n")
    run_entry(payload, {"TRACE_DIR": str(trace_dir)})
    evs2 = read_events(trace_dir / sid)
    tail2 = [e for e in evs2 if e["source"] == "tail"]
    uuids = [e["raw"].get("uuid") for e in tail2]
    check("tailer: resume ships new lines", set(uuids) >= {"u0", "u3", "u4"}, str(uuids))
    check("tailer: no duplicate u0", uuids.count("u0") == 1, str(uuids))
    check("tailer: seq strictly increasing",
          [e["seq"] for e in evs2] == sorted(e["seq"] for e in evs2))


def test_subagent_discovery(tmp: pathlib.Path) -> None:
    sid = "sess-sub"
    trace_dir = tmp / "traces"
    proj = tmp / "proj2"
    (proj / sid / "subagents").mkdir(parents=True, exist_ok=True)
    transcript = proj / f"{sid}.jsonl"
    transcript.write_text(json.dumps({"type": "assistant", "uuid": "m0"}) + "\n", encoding="utf-8")
    sub = proj / sid / "subagents" / "agent-aaa.jsonl"
    sub.write_text(json.dumps({"type": "user", "isSidechain": True, "uuid": "s0"}) + "\n", encoding="utf-8")

    payload = {"session_id": sid, "hook_event_name": "SubagentStop", "cwd": "/x",
               "reason": "done", "transcript_path": str(transcript)}
    run_entry(payload, {"TRACE_DIR": str(trace_dir)})
    evs = read_events(trace_dir / sid)
    sub_tail = [e for e in evs if e.get("tail_source", "").startswith("subagents/")]
    check("subagent: sidechain discovered & tailed", len(sub_tail) == 1, str(len(sub_tail)))


def test_encode_cwd_windows_fallback(tmp: pathlib.Path) -> None:
    """Pinned to this host's actual, empirically-observed ~/.claude/projects
    naming (ADR-capture-port.md §2 item 6): drive-letter ':' and the leading
    '.' of a dotfile-named project dir both collapse to '-', not just os.sep."""
    from tracecap.discover import encode_cwd
    check(
        "encode_cwd: matches real Claude Code slug for C:\\Users\\me\\.agents",
        encode_cwd(r"C:\Users\me\.agents") == "C--Users-me--agents",
        encode_cwd(r"C:\Users\me\.agents"),
    )


def test_tilde_expands_only_on_path_access(tmp: pathlib.Path) -> None:
    from tracecap.config import Config

    cfg = Config({})
    check("config: CLAUDE_HOME default keeps ~ raw",
          cfg.claude_home_raw == "~/.claude", cfg.claude_home_raw)
    check("config: TRACE_DIR default keeps ~ raw",
          cfg.trace_dir_raw == "~/.tracecap-traces", cfg.trace_dir_raw)
    check("config: trace_dir expands when accessed as path",
          cfg.trace_dir == pathlib.Path(os.path.expanduser("~/.tracecap-traces")),
          str(cfg.trace_dir))
    check("config: claude_home expands when accessed as path",
          cfg.claude_home == pathlib.Path(os.path.expanduser("~/.claude")),
          str(cfg.claude_home))


def test_subagent_lineage(tmp: pathlib.Path) -> None:
    """A0_3b: agent_id/spawn_depth/parent_tool_use_id stamped onto the tail
    envelope from the sidechain filename + its real .meta.json sidecar shape
    (grounded in an actual sidecar sampled from this host's
    ~/.claude/projects/C--Users-me/.../subagents/agent-a5c203f03dab77a47.meta.json:
    {"agentType":"general-purpose","description":"...","toolUseId":"call_0ihudwkl","spawnDepth":1})."""
    sid = "sess-lineage"
    trace_dir = tmp / "traces"
    proj = tmp / "proj-lineage"
    (proj / sid / "subagents").mkdir(parents=True, exist_ok=True)
    transcript = proj / f"{sid}.jsonl"
    transcript.write_text(json.dumps({"type": "assistant", "uuid": "root0"}) + "\n", encoding="utf-8")

    agent_hex = "a5c203f03dab77a47"
    sub = proj / sid / "subagents" / f"agent-{agent_hex}.jsonl"
    sub.write_text(json.dumps({"type": "user", "isSidechain": True, "uuid": "sub0"}) + "\n", encoding="utf-8")
    meta = proj / sid / "subagents" / f"agent-{agent_hex}.meta.json"
    meta.write_text(json.dumps({
        "agentType": "general-purpose",
        "description": "Research multi-agent orchestration SOTA",
        "toolUseId": "call_0ihudwkl",
        "spawnDepth": 1,
    }), encoding="utf-8")

    payload = {"session_id": sid, "hook_event_name": "SubagentStop", "cwd": "/x",
               "reason": "done", "transcript_path": str(transcript)}
    run_entry(payload, {"TRACE_DIR": str(trace_dir)})
    evs = read_events(trace_dir / sid)

    sub_tail = [e for e in evs if e.get("tail_source", "").startswith("subagents/")]
    check("lineage: subagent tail line present", len(sub_tail) == 1, str(len(sub_tail)))
    if sub_tail:
        e = sub_tail[0]
        check("lineage: agent_id from filename", e.get("agent_id") == agent_hex, str(e.get("agent_id")))
        check("lineage: spawn_depth from sidecar", e.get("spawn_depth") == 1, str(e.get("spawn_depth")))
        check("lineage: parent_tool_use_id from sidecar",
              e.get("parent_tool_use_id") == "call_0ihudwkl", str(e.get("parent_tool_use_id")))

    root_tail = [e for e in evs if e.get("tail_source") == "transcript.jsonl"]
    check("lineage: root session tail line present", len(root_tail) == 1, str(len(root_tail)))
    if root_tail:
        r = root_tail[0]
        check("lineage: root session agent_id is null", r.get("agent_id") is None, str(r.get("agent_id")))
        check("lineage: root session spawn_depth is 0", r.get("spawn_depth") == 0, str(r.get("spawn_depth")))


def test_concurrency(tmp: pathlib.Path) -> None:
    sid = "sess-conc"
    trace_dir = tmp / "traces"
    env = dict(os.environ); env["TRACE_DIR"] = str(trace_dir)
    procs = []
    for i in range(20):
        payload = {"session_id": sid, "hook_event_name": "PreToolUse",
                   "cwd": "/x", "tool_name": f"T{i}"}
        procs.append(subprocess.Popen(
            [sys.executable, str(ENTRY)], stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env))
    for i, p in enumerate(procs):
        p.communicate(json.dumps({"session_id": sid, "hook_event_name": "PreToolUse",
                                  "cwd": "/x", "tool_name": f"T{i}"}).encode("utf-8"))
    evs = read_events(trace_dir / sid)
    hooks = [e for e in evs if e["source"] == "hook"]
    seqs = sorted(e["seq"] for e in hooks)
    check("concurrency: all 20 lines present", len(hooks) == 20, str(len(hooks)))
    check("concurrency: seqs contiguous 1..20", seqs == list(range(1, 21)), str(seqs))


def test_rewrite(tmp: pathlib.Path) -> None:
    sid = "sess-rw"
    trace_dir = tmp / "traces"
    proj = tmp / "proj3"; proj.mkdir(parents=True, exist_ok=True)
    transcript = proj / f"{sid}.jsonl"
    transcript.write_text("\n".join(json.dumps({"type": "assistant", "uuid": f"a{i}"}) for i in range(4)) + "\n",
                          encoding="utf-8")
    payload = {"session_id": sid, "hook_event_name": "PostToolUse", "cwd": "/x",
               "transcript_path": str(transcript)}
    run_entry(payload, {"TRACE_DIR": str(trace_dir)})
    # shrink -> simulate compaction rewrite
    transcript.write_text(json.dumps({"type": "summary", "uuid": "c0"}) + "\n", encoding="utf-8")
    run_entry(payload, {"TRACE_DIR": str(trace_dir)})
    evs = read_events(trace_dir / sid)
    markers = [e for e in evs if e["event"] == "trace.rewrite_detected"]
    check("rewrite: detection marker emitted", len(markers) >= 1, str(len(markers)))
    check("rewrite: prior lines retained",
          any(e["raw"].get("uuid") == "a0" for e in evs if e["source"] == "tail"))


def test_sweep(tmp: pathlib.Path) -> None:
    sid = "sess-sweep"
    home = tmp / "home"; (home).mkdir(parents=True, exist_ok=True)
    trace_dir = tmp / "traces"
    enc = "-x"
    pdir = home / "projects" / enc
    (pdir / sid / "subagents").mkdir(parents=True, exist_ok=True)
    (pdir / sid / "tool-results").mkdir(parents=True, exist_ok=True)
    transcript = pdir / f"{sid}.jsonl"
    transcript.write_text(json.dumps({"type": "assistant", "uuid": "m"}) + "\n", encoding="utf-8")
    (pdir / sid / "subagents" / "agent-a.jsonl").write_text('{"uuid":"s"}\n', encoding="utf-8")
    (pdir / sid / "subagents" / "agent-a.meta.json").write_text('{"agentType":"Plan","toolUseId":"t1"}', encoding="utf-8")
    (pdir / sid / "tool-results" / "r1.txt").write_text("big output", encoding="utf-8")
    (pdir / f"{sid}.ccr-tip.json").write_text('{"eventId":"m"}', encoding="utf-8")
    (home / "plans").mkdir(exist_ok=True)
    (home / "plans" / "plan.md").write_text("# plan", encoding="utf-8")
    (home / "sessions").mkdir(exist_ok=True)
    (home / "sessions" / "607.json").write_text(json.dumps({"sessionId": sid, "version": "2.1.197", "entrypoint": "remote_mobile", "pid": 607}), encoding="utf-8")
    (home / "shell-snapshots").mkdir(exist_ok=True)
    (home / "shell-snapshots" / "snap.sh").write_text("export X=1", encoding="utf-8")
    (home / "CLAUDE.md").write_text("memory", encoding="utf-8")

    payload = {"session_id": sid, "hook_event_name": "SessionEnd", "cwd": "/x",
               "reason": "clear", "transcript_path": str(transcript)}
    run_entry(payload, {"TRACE_DIR": str(trace_dir), "CLAUDE_HOME": str(home)})

    sink = trace_dir / sid
    raw = sink / "raw"
    man_path = sink / "manifest.json"
    check("sweep: manifest written", man_path.exists())
    if not man_path.exists():
        return
    man = json.loads(man_path.read_text())
    expected = [
        "raw/transcript.jsonl", "raw/subagents/agent-a.jsonl",
        "raw/subagents/agent-a.meta.json", "raw/tool-results/r1.txt",
        "raw/ccr-tip.json", "raw/plans/plan.md", "raw/sessions/607.json",
        "raw/shell-snapshots/snap.sh", "raw/CLAUDE.md",
    ]
    sinks = {f["sink"] for f in man["files"]}
    for e in expected:
        check(f"sweep: copied {e}", e in sinks)
    check("sweep: no errors", man["errors"] == [], str(man["errors"]))
    check("sweep: version from sessions json", man["claude_code_version"] == "2.1.197")
    check("sweep: subagent count", man["counts"].get("subagents") == 1, str(man["counts"]))
    # sha256 integrity for transcript
    import hashlib
    want = hashlib.sha256((raw / "transcript.jsonl").read_bytes()).hexdigest()
    got = next((f.get("sha256") for f in man["files"] if f["sink"] == "raw/transcript.jsonl"), None)
    check("sweep: sha256 matches", want == got)


def test_spill_seq_rewrite(tmp: pathlib.Path) -> None:
    """M1 (correctness-findings.md #2): a spilled (lock-timeout) event's
    sentinel seq=-1 must be rewritten to a real, monotonic seq when
    merge_spills() folds it back in, and .offsets.json must advance past it
    -- otherwise the event is permanently invisible to any `seq>since`
    dashboard reconnect filter. Also pins the ordering guarantee: spills are
    re-stamped by ascending envelope ts, not by which pid's spill file
    happens to sort first alphabetically."""
    from tracecap import writer as writer_mod

    sid = "sess-spill"
    trace_dir = tmp / "traces"
    sink = writer_mod.Sink(trace_dir / sid)
    sink.ensure()

    # One normal, locked+sequenced append (mirrors a real hook firing) so
    # the merge must continue the seq counter, not start it from scratch.
    with sink.lock() as acquired:
        check("spill-test: setup lock acquired", acquired)
        state = sink.load_state()
        state["seq"] = state.get("seq", 0) + 1
        env = {"v": 1, "ts": "2026-07-07T10:00:00.000001+00:00", "seq": state["seq"],
               "session_id": sid, "event": "PreToolUse"}
        sink.append(json.dumps(env, separators=(",", ":")) + "\n")
        sink.save_state(state)

    # Two spilled (lock-timeout) events in two different pid files, filed in
    # an order that's the REVERSE of their capture ts -- proves the merge
    # sorts by ts, not by filename/pid or append order.
    spill_b = {"v": 1, "ts": "2026-07-07T10:00:02.000000+00:00", "seq": -1,
               "session_id": sid, "event": "PostToolUse", "tool_name": "B"}
    spill_a = {"v": 1, "ts": "2026-07-07T10:00:01.000000+00:00", "seq": -1,
               "session_id": sid, "event": "PostToolUse", "tool_name": "A"}
    sink.append_spill(json.dumps(spill_b, separators=(",", ":")) + "\n")  # this pid's file
    (sink.dir / "events.spill.999999.jsonl").write_text(
        json.dumps(spill_a, separators=(",", ":")) + "\n", encoding="utf-8")

    merged = sink.merge_spills()
    check("spill: two lines merged", merged == 2, str(merged))
    check("spill: spill files removed after merge",
          list(sink.dir.glob("events.spill.*.jsonl")) == [])

    lines = [json.loads(ln) for ln in sink.events_path.read_text(encoding="utf-8").splitlines() if ln.strip()]
    seqs = [e["seq"] for e in lines]
    check("spill: no seq=-1 remains", all(s != -1 for s in seqs), str(seqs))
    check("spill: all seq positive", all(s > 0 for s in seqs), str(seqs))
    check("spill: all seq unique", len(set(seqs)) == len(seqs), str(seqs))
    check("spill: seq strictly monotonic", seqs == sorted(seqs), str(seqs))

    by_tool = {e["tool_name"]: e["seq"] for e in lines if e["event"] == "PostToolUse"}
    check("spill: both spilled events present", set(by_tool) == {"A", "B"}, str(by_tool))
    check("spill: ordering guarantee -- earlier ts (A) got the lower seq",
          by_tool.get("A", 0) < by_tool.get("B", 0), str(by_tool))

    state_after = json.loads(sink.state_path.read_text(encoding="utf-8"))
    check(".offsets.json seq advanced past merged lines",
          state_after["seq"] == max(seqs), str(state_after))


def test_non_block(tmp: pathlib.Path) -> None:
    trace_dir = tmp / "traces"
    env = dict(os.environ); env["TRACE_DIR"] = str(trace_dir)
    # malformed JSON
    cp = subprocess.run([sys.executable, str(ENTRY)], input=b"{not json",
                        capture_output=True, env=env, timeout=30)
    check("nonblock: malformed -> exit 0", cp.returncode == 0)
    check("nonblock: malformed -> empty stdout", cp.stdout == b"")
    # valid payload but missing transcript file
    payload = {"session_id": "sess-missing", "hook_event_name": "PostToolUse",
               "cwd": "/x", "transcript_path": str(tmp / "nope.jsonl")}
    cp2 = run_entry(payload, {"TRACE_DIR": str(trace_dir)})
    check("nonblock: missing transcript -> exit 0", cp2.returncode == 0)
    check("nonblock: missing transcript -> empty stdout", cp2.stdout == b"")


def main() -> int:
    tests = [
        test_envelope_verbatim, test_tailer, test_subagent_discovery,
        test_encode_cwd_windows_fallback, test_tilde_expands_only_on_path_access,
        test_subagent_lineage,
        test_concurrency, test_rewrite, test_sweep, test_spill_seq_rewrite,
        test_non_block,
    ]
    for t in tests:
        with tempfile.TemporaryDirectory() as d:
            print(f"\n=== {t.__name__} ===")
            try:
                t(pathlib.Path(d))
            except Exception as exc:  # noqa: BLE001
                check(f"{t.__name__}: no exception", False, repr(exc))
    print("\n" + ("ALL PASSED" if not _failures else f"FAILURES: {_failures}"))
    return 1 if _failures else 0


if __name__ == "__main__":
    sys.exit(main())
