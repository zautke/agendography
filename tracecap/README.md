# tracecap

Hook-side trace capture for agent CLIs.

## agy (Antigravity CLI) → OTLP: `agy/agy_otel_hook.py`

agy has no native OTLP export ([antigravity-cli#366](https://github.com/google-antigravity/antigravity-cli/issues/366), open as of 2026-12-07; none through 1.5.25). This hook adapter turns agy's passive hook events into OTLP spans for the tracedeck gateway, with `service.name=agy` and `host.name=<host>`.

| agy event | span | key attributes |
|---|---|---|
| `PostToolUse` | `execute_tool <tool>` | `gen_ai.tool.name`, `gen_ai.tool.call.id`, `agy.step.index`, `error.type` (status ERROR) |
| `PostInvocation` | `chat <model>` | `gen_ai.usage.*`, `gen_ai.response.model`, `agy.invocation.num` |
| `Stop` | `invoke_agent agy` | `agy.termination_reason`, `agy.fully_idle` |

- **Trace grouping.** One trace per root conversation. The trace id is the `rootConversationId` (else `conversationId`) UUID, so `GET /api/traces/<uuid without dashes>` in Tempo finds it.
- **Token usage.** It comes from the conversation's `transcript.jsonl` row whose `step_index == initialNumSteps`. agy's hook payload carries no usage.
  - Fields agy did not report stay absent and are never written as 0.
  - `cache_read` and `cache_write` stay separate.
  - agy's `input_tokens` excludes cache reads, so `gen_ai.usage.input_tokens` is input plus cache_read plus cache_write, as semconv requires. agy's own figure is kept as `agy.usage.input_tokens`.
  - Thinking tokens appear only when the transcript row has them, which agy 1.5.25 rows do not.
- **Content is exported in full** (owner decision 2026-12-11): `lastUserInput` (`gen_ai.input.messages`), tool arguments (`gen_ai.tool.call.arguments`) and the transcript row of the step (`agy.transcript.row`: model output, tool result). The hook payload itself carries no tool result; the transcript row is the source (field names are agy's own, unverified for tool steps).
- **Never blocks agy.** The hook prints `{}`, exits 0 and hands the payload to a detached child, which exports with a 5 s timeout. Never register it for `PreToolUse`, because that event requires a permission `decision`.
- **Config.** `-m/--machine-env <dot-agents>/scripts/lib/machine_env.py` resolves `AGENT_OTEL_ENDPOINT` and `AGENT_OTEL_HEADERS` from the env contract, because hook processes do not inherit the shell env. There is no endpoint default; when it is unset, nothing is sent.

### Runbook

```text
# registration: dot-agents settings/global/agy-hooks.<host>.json -> ~/.gemini/config/hooks.json (bootstrap-symlinks)
# loaded?       grep "named hooks" ~/.gemini/antigravity-cli/cli.log   (hooks load only in trustedWorkspaces)
# check:        uv run --script tracecap/agy/test_agy_otel_hook.py
# debug export: echo '{"conversationId":"<uuid>"}' | uv run --script tracecap/agy/agy_otel_hook.py -e Stop -f -m ~/.agents/scripts/lib/machine_env.py
#               -f exports in-process and prints failures (e.g. "code: 401") to stderr
# verify:       curl http://adagio.local:4350/api/datasources/proxy/uid/tempo/api/traces/<uuid hex>
```

Known limits:

- Spans are point-in-time (zero duration), because agy gives no tool or model timing.
- On adagio, `adagio.local` resolves to link-local addresses first. The detached child can therefore take about 10 s to connect, which is off agy's path.
