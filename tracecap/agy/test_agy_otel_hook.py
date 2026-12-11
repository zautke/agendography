#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["opentelemetry-sdk"]
# ///
"""Payload -> span mapping check for agy_otel_hook.py. Run: uv run --script tracecap/agy/test_agy_otel_hook.py"""
import importlib.util
import json
import pathlib
import tempfile
import unittest

_spec = importlib.util.spec_from_file_location("hook", pathlib.Path(__file__).with_name("agy_otel_hook.py"))
hook = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(hook)

CONV = "f843be74-7717-424a-9d59-4f2657be06e1"
# rows as agy 1.5.25 writes them to transcript.jsonl (adagio, 2026-12-07)
ROWS = [
    {"step_index": 0, "source": "USER_EXPLICIT", "type": "USER_INPUT", "content": "Reply with exactly: ok"},
    {"step_index": 1, "source": "MODEL", "type": "PLANNER_RESPONSE", "model": "gemini-4-hydrogen-high",
     "input_tokens": 3142, "cache_read_tokens": 16078, "output_tokens": 930, "content": "ok"},
]


class Headers(unittest.TestCase):
    def test_standard_percent_encoded_and_org_literal_forms(self):
        want = {"authorization": "Bearer tok"}
        self.assertEqual(hook.otlp_headers("Authorization=Bearer%20tok"), want)  # OTEL_EXPORTER_OTLP_HEADERS
        self.assertEqual(hook.otlp_headers("Authorization=Bearer tok"), want)  # AGENT_OTEL_HEADERS
        self.assertEqual(hook.otlp_headers("a=1, Authorization=Bearer%20tok"), {"a": "1", **want})


class SpanMapping(unittest.TestCase):
    def test_post_invocation_usage_from_transcript(self):
        with tempfile.TemporaryDirectory() as d:
            t = pathlib.Path(d, "transcript.jsonl")
            t.write_text("\n".join(json.dumps(r) for r in ROWS) + "\n", encoding="utf-8")
            p = {"hookEventName": "PostInvocation", "conversationId": CONV, "modelName": "gemini-4-hydrogen-high",
                 "invocationNum": 0, "initialNumSteps": 1, "transcriptPath": str(t), "lastUserInput": "secret"}
            name, attrs, err = hook.span_fields("PostInvocation", p, hook.invocation_usage(p))
        self.assertEqual(name, "chat gemini-4-hydrogen-high")
        self.assertEqual(attrs["gen_ai.usage.input_tokens"], 3142 + 16078)  # semconv: includes cache reads
        self.assertEqual(attrs["agy.usage.input_tokens"], 3142)  # agy's own (uncached) figure
        self.assertEqual(attrs["gen_ai.usage.output_tokens"], 930)
        self.assertEqual(attrs["gen_ai.usage.cache_read.input_tokens"], 16078)
        self.assertNotIn("gen_ai.usage.cache_write.input_tokens", attrs)  # not reported -> absent
        self.assertNotIn("gen_ai.usage.reasoning.output_tokens", attrs)
        self.assertEqual(attrs["gen_ai.response.model"], "gemini-4-hydrogen-high")
        self.assertIn("secret", attrs["gen_ai.input.messages"])  # content exported in full
        self.assertEqual(json.loads(attrs["agy.transcript.row"])["content"], "ok")  # model output
        self.assertEqual(err, "")

    def test_no_matching_step_means_no_usage(self):
        p = {"initialNumSteps": 7, "transcriptPath": "/nonexistent/transcript.jsonl"}
        _, attrs, _ = hook.span_fields("PostInvocation", p, hook.invocation_usage(p))
        self.assertFalse([k for k in attrs if k.startswith("gen_ai.usage.")])

    def test_post_tool_use_and_error(self):
        p = {"conversationId": CONV, "toolCall": {"id": "toolu_01", "name": "run_command", "args": {"CommandLine": "x"}},
             "stepIdx": 5, "error": "exit status 1"}
        name, attrs, err = hook.span_fields("PostToolUse", p, {})
        self.assertEqual(name, "execute_tool run_command")
        self.assertEqual((attrs["gen_ai.tool.name"], attrs["gen_ai.tool.call.id"], attrs["agy.step.index"]),
                         ("run_command", "toolu_01", 5))
        self.assertEqual(err, "exit status 1")
        self.assertEqual(json.loads(attrs["gen_ai.tool.call.arguments"]), {"CommandLine": "x"})  # args exported
        long = "e" * 1000
        self.assertEqual(hook.span_fields("PostToolUse", {**p, "error": long}, {})[2], long)  # error never truncated

    def test_stop_and_trace_id(self):
        p = {"conversationId": "child", "rootConversationId": CONV, "terminationReason": "NO_TOOL_CALL", "fullyIdle": True}
        name, attrs, _ = hook.span_fields("Stop", p, {})
        self.assertEqual((name, attrs["agy.termination_reason"], attrs["agy.fully_idle"]),
                         ("invoke_agent agy", "NO_TOOL_CALL", True))
        self.assertEqual(f"{hook.trace_ids(p)[0]:032x}", CONV.replace("-", ""))  # grouped under the root conversation

    def test_cli_contract(self):
        self.assertIsNone(hook.parse_args(["-e", "PreToolUse"]))  # never a PreToolUse hook
        self.assertIsNone(hook.parse_args(["PostToolUse"]))  # no positional args
        self.assertEqual(hook.parse_args(["--event", "Stop", "-f"])["foreground"], True)


if __name__ == "__main__":
    unittest.main()
