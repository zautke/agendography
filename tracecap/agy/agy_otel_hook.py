#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "opentelemetry-exporter-otlp-proto-http",
#     "opentelemetry-sdk",
# ]
# ///
"""Antigravity CLI (agy) hook -> OTLP span exporter for the tracedeck gateway.

agy has no native OTLP export (google-antigravity/antigravity-cli#366), so this hook turns the
passive events (PostToolUse, PostInvocation, Stop) into one span each, service.name=agy. Spans of
one conversation share a trace id derived from rootConversationId (else conversationId).
PostInvocation spans carry gen_ai.usage.* read from the transcript row of that invocation's model
step; a field agy did not report stays absent (never 0) and cache read/write stay separate.
Content is exported in full (owner decision 2026-12-11): lastUserInput, tool arguments and the
transcript row of the step (model output / tool result), as JSON strings.

agy waits on every hook, so the hook prints {} and exits 0 at once; the export runs in a detached
child with a bounded timeout. Never register it for PreToolUse: that event requires a decision.
"""
from __future__ import annotations

import hashlib
import json
import os
import platform
import subprocess
import sys
import uuid
from pathlib import Path

EVENTS = ("PostToolUse", "PostInvocation", "Stop")
EXPORT_TIMEOUT_S = 5
TRANSCRIPT_TAIL_BYTES = 4 << 20
# transcript.jsonl usage field -> OTel GenAI semconv attribute
USAGE_ATTRS = {
    "input_tokens": "gen_ai.usage.input_tokens",
    "output_tokens": "gen_ai.usage.output_tokens",
    "thinking_tokens": "gen_ai.usage.reasoning.output_tokens",
    "cache_read_tokens": "gen_ai.usage.cache_read.input_tokens",
    "cache_write_tokens": "gen_ai.usage.cache_write.input_tokens",
    "cache_creation_input_tokens": "gen_ai.usage.cache_write.input_tokens",
}


def Usage() -> str:
    return ("agy_otel_hook.py -e|--event PostToolUse|PostInvocation|Stop [-m|--machine-env PATH]\n"
            "                 [-f|--foreground] [-c|--child] [-h|--help]\n"
            "  Reads the agy hook payload on stdin, prints {} and exports one span to\n"
            "  $AGENT_OTEL_ENDPOINT/v1/traces with $AGENT_OTEL_HEADERS. Always exits 0.\n"
            "  -e, --event        hook event the command is registered for (required)\n"
            "  -m, --machine-env  dot-agents scripts/lib/machine_env.py; resolves AGENT_OTEL_* through the\n"
            "                     host env-contract chain (hook processes do not inherit the shell env)\n"
            "  -f, --foreground   export in this process and log failures to stderr (debugging)\n"
            "  -c, --child        internal: the detached exporter process\n"
            "  -h, --help         show this message\n")


def parse_args(argv: list[str]) -> dict | None:
    opts = {"event": None, "machine_env": None, "foreground": False, "child": False}
    it = iter(argv)
    for a in it:
        if a in ("-e", "--event"):
            opts["event"] = next(it, None)
        elif a in ("-m", "--machine-env"):
            opts["machine_env"] = next(it, None)
        elif a in ("-f", "--foreground"):
            opts["foreground"] = True
        elif a in ("-c", "--child"):
            opts["child"] = True
        else:
            return None
    return opts if opts["event"] in EVENTS else None


def _count(v) -> int | None:
    return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else None


def invocation_usage(payload: dict) -> dict:
    """The transcript row of this invocation's model step (step_index == initialNumSteps), else {}."""
    return step_row(payload, _count(payload.get("initialNumSteps")), need="output_tokens")


def step_row(payload: dict, step: int | None, need: str | None = None) -> dict:
    """The last transcript row with step_index == step (and the `need` key, if given), else {}."""
    path = payload.get("transcriptPath")
    if step is None or not isinstance(path, str):
        return {}
    try:
        with open(Path(path).expanduser(), "rb") as f:
            size = f.seek(0, os.SEEK_END)
            f.seek(max(0, size - TRANSCRIPT_TAIL_BYTES))
            lines = f.read().splitlines()[1 if size > TRANSCRIPT_TAIL_BYTES else 0:]
    except OSError:
        return {}
    for line in reversed(lines):
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict) and row.get("step_index") == step and (need is None or need in row):
            return row
    return {}


def trace_ids(payload: dict) -> tuple[int, int]:
    """(trace_id, parent span_id) shared by every span of one root conversation."""
    conv = str(payload.get("rootConversationId") or payload.get("conversationId") or "unknown")
    digest = hashlib.sha256(conv.encode()).digest()
    try:
        tid = uuid.UUID(conv).int  # Tempo trace id == the conversation UUID, so it is searchable
    except ValueError:
        tid = int.from_bytes(digest[:16], "big")
    return tid, int.from_bytes(digest[16:24], "big") or 1


def span_fields(event: str, payload: dict, row: dict) -> tuple[str, dict, str]:
    """(span name, attributes, error text) for one hook payload; pure, no I/O."""
    tool = payload.get("toolCall") if isinstance(payload.get("toolCall"), dict) else {}
    attrs = {"agy.hook.event": event, "gen_ai.provider.name": "gcp.gemini"}
    for key, attr in (("conversationId", "gen_ai.conversation.id"), ("rootConversationId", "agy.root_conversation.id"),
                      ("modelName", "gen_ai.request.model"), ("stepIdx", "agy.step.index"),
                      ("invocationNum", "agy.invocation.num"), ("initialNumSteps", "agy.initial_num_steps"),
                      ("executionNum", "agy.execution.num"), ("terminationReason", "agy.termination_reason"),
                      ("fullyIdle", "agy.fully_idle")):
        if payload.get(key) not in (None, ""):
            attrs[attr] = payload[key]
    if payload.get("lastUserInput") not in (None, ""):
        attrs["gen_ai.input.messages"] = json.dumps(
            [{"role": "user", "parts": [{"type": "text", "content": payload["lastUserInput"]}]}], ensure_ascii=False, default=str)
    if event == "PostToolUse":
        name = f"execute_tool {tool.get('name') or 'unknown'}"
        if "args" in tool:
            attrs["gen_ai.tool.call.arguments"] = json.dumps(tool["args"], ensure_ascii=False, default=str)
        if row:  # the transcript row of this tool step: carries the tool result (field names are agy's own)
            attrs["agy.transcript.row"] = json.dumps(row, ensure_ascii=False, default=str)
        attrs["gen_ai.operation.name"] = "execute_tool"
        for key, attr in (("name", "gen_ai.tool.name"), ("id", "gen_ai.tool.call.id")):
            if tool.get(key):
                attrs[attr] = tool[key]
    elif event == "PostInvocation":
        name = f"chat {payload.get('modelName') or 'agy'}"
        attrs["gen_ai.operation.name"] = "chat"
        if row.get("model"):
            attrs["gen_ai.response.model"] = row["model"]
        if row:  # the model step: its content is the model output
            attrs["agy.transcript.row"] = json.dumps(row, ensure_ascii=False, default=str)
        for field, attr in USAGE_ATTRS.items():
            if (n := _count(row.get(field))) is not None:
                attrs[attr] = n
        if (raw_in := attrs.get("gen_ai.usage.input_tokens")) is not None:
            # agy's input_tokens excludes cache reads/writes (its total_tokens == input + output);
            # semconv input_tokens includes them. Keep agy's own figure for reconciliation.
            attrs["agy.usage.input_tokens"] = raw_in
            attrs["gen_ai.usage.input_tokens"] = raw_in + attrs.get("gen_ai.usage.cache_read.input_tokens", 0) \
                + attrs.get("gen_ai.usage.cache_write.input_tokens", 0)
    else:
        name = "invoke_agent agy"
        attrs["gen_ai.operation.name"] = "invoke_agent"
    error = str(payload.get("error") or "")
    if error:
        attrs["error.type"] = error
    return name, attrs, error


def hook_row(event: str, payload: dict) -> dict:
    if event == "PostInvocation":
        return invocation_usage(payload)
    if event == "PostToolUse":
        return step_row(payload, _count(payload.get("stepIdx")))
    return {}


def otel_env(machine_env: str | None) -> dict:
    if not machine_env:
        return dict(os.environ)
    sys.path.insert(0, str(Path(machine_env).resolve().parent))
    import machine_env as me  # dot-agents env-contract resolver; process env still wins inside it
    return me.resolve()


def otlp_headers(raw: str) -> dict:
    """OTLP header string -> dict via the SDK's own parser: percent-decodes values
    (``Bearer%20tok``), trims names, and (liberal) accepts the org's literal-space form."""
    from opentelemetry.util.re import parse_env_headers

    return dict(parse_env_headers(raw, liberal=True))


def export(event: str, payload: dict, machine_env: str | None) -> None:
    env = otel_env(machine_env)
    # Org names first; the standard OTLP vars keep the hook usable outside dot-agents.
    endpoint = env.get("AGENT_OTEL_ENDPOINT") or env.get("OTEL_EXPORTER_OTLP_ENDPOINT")
    if not endpoint:
        raise SystemExit("agy_otel_hook: AGENT_OTEL_ENDPOINT / OTEL_EXPORTER_OTLP_ENDPOINT unset (env or --machine-env)")
    raw_headers = env.get("AGENT_OTEL_HEADERS") or env.get("OTEL_EXPORTER_OTLP_HEADERS", "")
    headers = otlp_headers(raw_headers)

    from opentelemetry import trace
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import SimpleSpanProcessor

    name, attrs, error = span_fields(event, payload, hook_row(event, payload))
    provider = TracerProvider(resource=Resource.create({"service.name": "agy", "host.name": platform.node()}))
    provider.add_span_processor(SimpleSpanProcessor(OTLPSpanExporter(
        endpoint=endpoint.rstrip("/") + "/v1/traces", headers=headers, timeout=EXPORT_TIMEOUT_S)))
    tid, parent = trace_ids(payload)
    ctx = trace.set_span_in_context(trace.NonRecordingSpan(trace.SpanContext(
        tid, parent, is_remote=True, trace_flags=trace.TraceFlags(trace.TraceFlags.SAMPLED))))
    span = provider.get_tracer("agentography.tracecap.agy").start_span(name, context=ctx, attributes=attrs)
    if error:
        span.set_status(trace.Status(trace.StatusCode.ERROR, error))
    span.end()
    provider.shutdown()


def detach(argv: list[str], raw: bytes) -> None:
    """Hand the payload to a detached copy of this script; agy does not wait for it."""
    kw: dict = {"stdin": subprocess.PIPE, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
    if os.name == "nt":
        kw["creationflags"] = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        kw["start_new_session"] = True
    p = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "--child", *argv], **kw)
    p.stdin.write(raw)
    p.stdin.close()


def main(argv: list[str]) -> int:
    if argv[:1] in (["-h"], ["--help"]):
        sys.stdout.write(Usage())
        return 0
    opts = parse_args(argv)
    if opts is None:
        sys.stderr.write(Usage())
        print("{}")
        return 0
    raw = sys.stdin.buffer.read()
    if not opts["child"]:
        print("{}", flush=True)  # passive answer first: telemetry never changes agy's behaviour
    try:
        if opts["child"] or opts["foreground"]:
            export(opts["event"], json.loads(raw or b"{}"), opts["machine_env"])
        else:
            detach(argv, raw)
    except BaseException as e:  # noqa: BLE001 - a telemetry failure must never fail the hook
        if opts["foreground"]:
            print(f"agy_otel_hook: {type(e).__name__}: {e}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
