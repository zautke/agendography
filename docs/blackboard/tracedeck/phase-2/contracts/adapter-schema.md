# adapter-schema.md — DashEvent normalized envelope

Author: TRC-002 Stream Contract Architect. Date 2026-07-06. Status: proposed (Phase 3 implements, does not deviate without a new ADR).

Read against REAL data, not assumption: `platform/claude/hooks/tracecap/schema.py` (full read) and `platform/claude/hooks/tracecap/eventstream.py` (full read) for the tracecap side; 5 real lines pulled from session `dd5c43dc-3158-4d91-bacc-24a1457ba1fa` (24 sessions exist under `C:\Users\me\.claude-traces\`) for the legacy side, plus that session's `manifest.json` and `control.jsonl`/`events.jsonl`. `C:\Users\me\.claude\traces\` (tracecap's own sink root) is confirmed **empty** — tracecap is not yet wired, per the plan. All tracecap mapping below is therefore derived from reading `schema.py`'s code, not from a live sample.

## 0. Three schema mismatches found and resolved (not assumed in Phase-1)

Phase-1's research-memo described the legacy envelope as `rec: marker|line`. Reading real data shows **three** physical `rec` kinds, not two:

1. **Legacy has a third `rec` kind: `"control"`.** `events.jsonl` holds `rec:"marker"` and `rec:"line"`; a *separate physical file*, `control.jsonl`, holds `rec:"control"` exclusively (verified: every one of the first 105+ lines and a spot check of `SessionStart`/`SessionEnd` records in `control.jsonl` show `"rec":"control"`, never `"marker"` there). `rec:"control"` is legacy's hook-firing record — the direct analog of tracecap's `source:"hook"` — and carries `tool_name`/`tool_input`/`tool_response` directly on `raw`, unlike `rec:"line"` records (which carry a verbatim transcript line). **Resolution: `rec:"control"` maps to `DashEvent.kind:"hook"`**, same tier as tracecap's `source:"hook"`. The adapter must tail **both** `events.jsonl` and `control.jsonl` per legacy session directory, not just `events.jsonl`.

2. **Legacy `seq` is a single session-global counter spanning both physical files.** Confirmed empirically: `control.jsonl`'s `SessionEnd` record for this session is `seq:9187`, and the session's `manifest.json` records `"seq": 9207` as its current high-water mark — consistent with one shared counter incrementing across `events.jsonl` + `control.jsonl` combined, not two independent per-file counters. **Consequence for the adapter:** catch-up/replay must merge-sort both files by the embedded `seq` field to reconstruct true session order; it cannot assume either file's physical line order alone is the session's chronological order (see `sse-protocol.md` §3).

3. **Legacy's `raw` field is not uniformly typed.** For `rec:"line"`, `raw` is a **JSON-encoded string** (the transcript line, double-serialized — confirmed: `"raw":"{\"parentUuid\":null,...}"`). For `rec:"control"`, `raw` is already a **native JSON object** (confirmed: `"raw":{"session_id":"...",...}`). The adapter must detect (`typeof raw === "string" ? JSON.parse(raw) : raw`) and normalize before use; `DashEvent.raw` always holds the parsed object form, never a double-encoded string.

A fourth, smaller finding, load-bearing for subagent lineage (the brief's explicit first-class requirement):

4. **CORRECTED 2026-07-07 (Phase-2 Overseer blocking finding).** The original draft of this finding claimed tracecap's subagent lineage is recoverable by the adapter joining `manifest.json.sources[tail_source]`, "confirmed by reading this session's tracecap-shaped manifest structure." That claim was false. Direct read of `poacher.py`'s `sweep()` — the only code that writes tracecap's `manifest.json` — shows its keys are `v, session_id, claude_code_version, entrypoint, pid, captured_at, session_end_reason, cwd, counts, files, errors`: **no `sources` map, no `seq`, anywhere.** The manifest actually read when the original claim was authored belonged to the **legacy** sink (`TRACE_ROOT`) for the same session directory — tracecap's own sink root (`TRACE_DIR`) was, and at the time was confirmed to be, empty. tracecap's `schema.py` (`build_hook_envelope`/`build_tail_envelope`, `schema.py:61-111`) genuinely carries no `agent_id`/`spawn_depth`/`parent_tool_use_id` today, on the envelope or anywhere else in tracecap's current output — grepped the whole package, zero matches.

   **Real fix (ratified in `architecture.md` §3 item 1 / `task-dag.md` `A0_3b`):** tracecap's own on-disk inputs already carry this data, just unread. Every `subagents/agent-<hex>.jsonl` sidechain file has a sibling `agent-<hex>.meta.json` written by Claude Code itself — confirmed on real, live sessions on this host (e.g. `agent-a025f92d748486a46.meta.json` = `{"agentType":"general-purpose","description":"...","toolUseId":"toolu_01HJofVHcpg55xuUnF7AVACG"}`; sampled across 15+ other real sessions, most additionally carry `"spawnDepth":1`). `poacher.py` already copies these `.meta.json` files verbatim into `raw/subagents/` (its glob is `*`, not `*.jsonl`), but nothing parses their content today. Phase 3's A0 lane adds a small tailer enhancement: derive `agent_id` from the sidechain filename itself, read the sibling `.meta.json` once per source, and stamp `agent_id` / `spawn_depth` (default `1` if `spawnDepth` absent, matching legacy's own `meta.get("spawnDepth", 1)` fallback exactly) / `parent_tool_use_id` (from `toolUseId`) onto the tail envelope as new top-level fields alongside the existing `tail_source`/`tail_lineno`.

   **After this lands, the adapter's lineage handling is a plain passthrough for BOTH sinks** — read the fields directly off whichever envelope, no join logic anywhere. This is simpler than the original (incorrect) join design, and it is non-optional: `capture-test-plan.md`'s parity diff compares these exact fields between sinks, so tracecap cannot reach parity while it emits none of them. Legacy, unaffected by any of this, already threads lineage per-line today (`source.agent_id/spawn_depth/parent_tool_use_id` inline on every `rec:"line"` record).

A related, smaller fidelity gap: tracecap's `build_tail_envelope` also does not surface `uuid`/`parentUuid`/`isSidechain` (legacy's `idx`) — only `event` (`line_obj.type`) and a best-effort `tool_name` sniffed out of `content[]`. Since tracecap tails the *same* `~/.claude/projects/**/*.jsonl` transcript format legacy does, `uuid`/`parentUuid`/`isSidechain` are present in `raw` regardless; **the adapter derives `DashEvent.idx` for tracecap `kind:"line"` the same way it does for legacy — by reading `raw.uuid`/`raw.parentUuid`/`raw.isSidechain` directly — rather than relying on tracecap's envelope to expose it.**

## 1. DashEvent — Zod schema (TypeScript, strict)

```typescript
import { z } from "zod";

/** Subagent lineage. First-class per plan requirement — present on every DashEvent,
 *  root-session events carry depth 0 / id null, not an absent field. */
export const AgentLineage = z.object({
  id: z.string().nullable(),
  depth: z.number().int().min(0),
  parentToolUseId: z.string().nullable(),
});
export type AgentLineage = z.infer<typeof AgentLineage>;

/** Transcript-line identity, only populated for kind:"line". */
export const TranscriptIdx = z.object({
  type: z.string().nullable(),
  uuid: z.string().nullable(),
  parentUuid: z.string().nullable(),
  slug: z.string().nullable(),
  isSidechain: z.boolean().nullable(),
});
export type TranscriptIdx = z.infer<typeof TranscriptIdx>;

/** Provenance breadcrumb into the physical sink file. Distinct from — and never
 *  authoritative over — tracecap's own `.offsets.json`; see sse-protocol.md §4
 *  offset-ownership ruling (ADR-capture-port.md §3). lineNo is populated instead
 *  of offset/len for tracecap tail envelopes, which carry no byte offset. */
export const SourceRef = z.object({
  path: z.string().nullable(),
  offset: z.number().int().nullable(),
  len: z.number().int().nullable(),
  lineNo: z.number().int().nullable(),
});
export type SourceRef = z.infer<typeof SourceRef>;

export const DashEvent = z.object({
  schemaV: z.literal(1),                                  // adapter's OWN version; independent of tracecap's `v` / legacy's `trace_v`, both preserved verbatim inside `raw`
  sink: z.enum(["tracecap", "legacy"]),
  sessionId: z.string(),
  seq: z.number().int(),                                   // session-scoped monotonic ordering key — see §2 per-sink semantics; namespaced in SSE id, see sse-protocol.md
  ts: z.string(),                                          // ISO-8601 UTC
  kind: z.enum(["hook", "line", "marker", "stream"]),      // stream = tracecap Plane 2 (eventstream.jsonl) only; legacy never emits kind:"stream"
  event: z.string().nullable(),                            // hook_event_name / transcript line type / marker name / eventstream phase
  toolName: z.string().nullable(),
  cwd: z.string().nullable(),
  permissionMode: z.string().nullable(),
  agent: AgentLineage,                                     // never absent; root session = {id:null, depth:0, parentToolUseId:null}
  idx: TranscriptIdx.nullable(),                            // populated only for kind:"line"; null otherwise
  source: SourceRef.nullable(),                             // populated only for kind:"line" (both sinks) and kind:"stream"; null for kind:"hook"/"marker"
  raw: z.unknown(),                                         // verbatim original payload — always JSON-object form (see §0 finding 3), never truncated/redacted unless tracecap's own opt-in TRACE_REDACT/max_payload was already applied upstream
});
export type DashEvent = z.infer<typeof DashEvent>;
```

No speculative fields: nothing here is not already present, in some form, in one of the two source envelopes.

## 2. Field-by-field mapping

### tracecap envelope (`schema.py`) → DashEvent

| tracecap field | Present on | → DashEvent field | Note |
|---|---|---|---|
| `v` | all | *(preserved in `raw` only)* | tracecap's own schema version; not the adapter's `schemaV` |
| `ts` | all | `ts` | |
| `seq` | all | `seq` | Global within `events.jsonl` for that session (Plane 1 only — see §2b for Plane 2) |
| `session_id` | all | `sessionId` | |
| `event` | all | `event` | `hook_event_name` (hook) / transcript `type` (tail) / marker name (tracecap marker) |
| `cwd` | hook only | `cwd` | null for tail/marker |
| `permission_mode` | hook only | `permissionMode` | null for tail/marker |
| `tool_name` | hook + tail (best-effort sniff) | `toolName` | |
| `transcript_path` | hook only | *(preserved in `raw` only)* | no dedicated top-level slot — low value, avoids a speculative field |
| `source` (`"hook"\|"tail"\|"tracecap"`) | all | `kind` (`"hook"\|"line"\|"marker"`) | 1:1 rename |
| `tail_source` | tail only | `source.path` | `agent_id` is derived from this same string's filename (`subagents/agent-<hex>.jsonl` → `<hex>`), not joined from any manifest — see §0 finding 4 (corrected) |
| `tail_lineno` | tail only | `source.lineNo` | tracecap carries no byte offset — `source.offset`/`source.len` stay null for this sink |
| `agent_id` / `spawn_depth` / `parent_tool_use_id` (new field, A0 lane — see §0 finding 4) | tail only, subagent sources | `agent.id` / `agent.depth` / `agent.parentToolUseId` | **Plain passthrough.** Populated by A0's tailer enhancement, which reads the sidechain's sibling `agent-<hex>.meta.json` sidecar — not joined from `manifest.json`, which carries no such data for tracecap |
| *(absent)* | tail | `idx.*` | derived by the adapter from `raw.uuid`/`raw.parentUuid`/`raw.isSidechain` directly, same as legacy |
| `raw` | all | `raw` | already a native object — no re-parse needed (unlike legacy, §0 finding 3) |

### tracecap Plane 2 (`eventstream.jsonl`, `eventstream.py`) → DashEvent

No `session_id`/`seq`/`ts` exist in this file's own records at all — it is a raw tee of an external SSE feed (`{"phase":"history"|"live","event":{...}}` or `{"phase":"live","raw_text":"..."}`).

| eventstream field | → DashEvent field | Note |
|---|---|---|
| *(none — injected)* | `sessionId` | from the sink directory name (`TRACE_DIR/<session_id>/eventstream.jsonl`) |
| *(none — synthesized)* | `seq` | tailer's own 0-based line index within `eventstream.jsonl`; **namespaced separately in the SSE `id:` field** (`stream:<lineNo>`) so it never collides with the Plane-1 `seq` space for the same session — see sse-protocol.md §2 |
| *(none — best-effort)* | `ts` | `event.timestamp` if the nested event object carries one, else the tailer's own read-time (documented as approximate, not authoritative) |
| `phase` / `event.type` | `event` | |
| *(n/a)* | `kind` | always `"stream"` |
| whole record | `raw` | verbatim |
| *(n/a)* | `agent` | `{id:null, depth:0, parentToolUseId:null}` — Plane 2 carries no lineage; not applicable, not omitted |

### legacy trace-capture envelope → DashEvent

| legacy field | Present on | → DashEvent field | Note |
|---|---|---|---|
| `trace_v` | all | *(preserved in `raw` only)* | |
| `rec` (`"marker"\|"line"\|"control"`) | all | `kind` (`"marker"\|"line"\|"hook"`) | **`"control"→"hook"`, resolved mismatch — §0 finding 1** |
| `seq` | all | `seq` | session-global across `events.jsonl`+`control.jsonl` combined — §0 finding 2 |
| `session_id` | all | `sessionId` | |
| `captured_at` | all | `ts` | |
| `event` | control only | `event` | e.g. `PreToolUse`/`PostToolUse`/`SessionStart`/`SessionEnd` |
| `marker` | marker only | `event` | e.g. `reconcile` |
| `note` | marker only | *(preserved in `raw` only)* | low value, no dedicated slot |
| `agent_id` (top-level) | control only | `agent.id` | control's own top-level lineage field, distinct from `source.agent_id` used on `rec:"line"` |
| `agent_type` | control only | *(preserved in `raw` only)* | |
| `permission_mode` (top-level) | control only | `permissionMode` | |
| `source.kind` | line only | *(not mapped — informational; `"session"` vs `"subagent"` is already implied by `agent.depth`)* | |
| `source.path` | line only | `source.path` | |
| `source.offset` / `source.len` | line only | `source.offset` / `source.len` | legacy carries true byte offsets, unlike tracecap's tail envelope |
| `source.agent_id` | line only | `agent.id` | |
| `source.spawn_depth` | line only | `agent.depth` | |
| `source.parent_tool_use_id` | line only | `agent.parentToolUseId` | |
| `idx.type/uuid/parentUuid/slug/isSidechain` | line only | `idx.*` | 1:1, already first-class in legacy |
| `raw` | all | `raw` | **string for `rec:"line"`, object for `rec:"control"` — must `JSON.parse` the string case (§0 finding 3)**; `tool_name`/`tool_input`/`tool_response`/`cwd` for a `rec:"control"` hook record live one level down, inside `raw` itself (e.g. `raw.tool_name`, `raw.cwd`) — the adapter also hoists `raw.tool_name`→`toolName` and `raw.cwd`→`cwd` for `rec:"control"` records, since legacy's top-level envelope (unlike tracecap's hook envelope) does not duplicate them at the top level |

## 3. Five worked examples (real data, session `dd5c43dc-3158-4d91-bacc-24a1457ba1fa`)

### 3.1 Hook marker (reconcile)

Input (`events.jsonl` line 1):
```json
{"trace_v":1,"rec":"marker","seq":2,"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","captured_at":"2026-07-04T02:13:26Z","marker":"reconcile","note":"global_sweep"}
```

→ DashEvent:
```json
{
  "schemaV": 1, "sink": "legacy",
  "sessionId": "dd5c43dc-3158-4d91-bacc-24a1457ba1fa",
  "seq": 2, "ts": "2026-07-04T02:13:26Z",
  "kind": "marker", "event": "reconcile",
  "toolName": null, "cwd": null, "permissionMode": null,
  "agent": {"id": null, "depth": 0, "parentToolUseId": null},
  "idx": null, "source": null,
  "raw": {"trace_v":1,"rec":"marker","seq":2,"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","captured_at":"2026-07-04T02:13:26Z","marker":"reconcile","note":"global_sweep"}
}
```

### 3.2 Transcript line with `isSidechain:true` (subagent user message)

Input (`events.jsonl` line 47, `raw` shown already-parsed for readability — on disk it is a JSON string per §0 finding 3):
```json
{"trace_v":1,"rec":"line","seq":69,"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","captured_at":"2026-07-04T02:21:44Z",
 "source":{"kind":"subagent","path":"...\\subagents\\agent-adotnet-sota-8c44baf33ed0f5aa.jsonl","offset":0,"len":2583,
           "agent_id":"adotnet-sota-8c44baf33ed0f5aa","spawn_depth":1,"parent_tool_use_id":null},
 "raw":"{\"parentUuid\":null,\"isSidechain\":true,\"promptId\":\"8185953e-...\",\"agentId\":\"adotnet-sota-8c44baf33ed0f5aa\",\"type\":\"user\",\"message\":{...},\"uuid\":\"b7c30c91-8214-4cd9-b5db-3c144566b628\",\"cwd\":\"C:\\\\Users\\\\me\\\\dev\\\\harness\",...,\"slug\":\"use-kb-prime-use-superpowers-shiny-shannon\"}",
 "idx":{"type":"user","uuid":"b7c30c91-8214-4cd9-b5db-3c144566b628","parentUuid":null,"slug":"use-kb-prime-use-superpowers-shiny-shannon","isSidechain":true}}
```

→ DashEvent:
```json
{
  "schemaV": 1, "sink": "legacy",
  "sessionId": "dd5c43dc-3158-4d91-bacc-24a1457ba1fa",
  "seq": 69, "ts": "2026-07-04T02:21:44Z",
  "kind": "line", "event": "user",
  "toolName": null, "cwd": "C:\\Users\\me\\dev\\harness", "permissionMode": null,
  "agent": {"id": "adotnet-sota-8c44baf33ed0f5aa", "depth": 1, "parentToolUseId": null},
  "idx": {"type": "user", "uuid": "b7c30c91-8214-4cd9-b5db-3c144566b628", "parentUuid": null, "slug": "use-kb-prime-use-superpowers-shiny-shannon", "isSidechain": true},
  "source": {"path": "...\\subagents\\agent-adotnet-sota-8c44baf33ed0f5aa.jsonl", "offset": 0, "len": 2583, "lineNo": null},
  "raw": { "parentUuid": null, "isSidechain": true, "type": "user", "message": {"...": "..."}, "uuid": "b7c30c91-8214-4cd9-b5db-3c144566b628", "cwd": "C:\\Users\\me\\dev\\harness", "slug": "use-kb-prime-use-superpowers-shiny-shannon" }
}
```
`cwd` here is hoisted from `raw.cwd` — legacy's `rec:"line"` envelope carries no top-level `cwd` of its own (only `rec:"control"` does).

### 3.3 Tool PreToolUse/PostToolUse pair (matched by `tool_use_id`)

Input Pre (`control.jsonl` line 700, `seq:1978`):
```json
{"trace_v":1,"rec":"control","seq":1978,"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","captured_at":"2026-07-04T07:25:19Z","event":"PreToolUse","permission_mode":"bypassPermissions",
 "raw":{"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","cwd":"C:\\Users\\me\\dev\\harness\\client","hook_event_name":"PreToolUse","tool_name":"Read","tool_input":{"file_path":"C:\\Users\\me\\dev\\harness\\client\\vite.config.ts"},"tool_use_id":"toolu_01EvKVnjCZKNPCVuibvHx4UZ"}}
```
Input Post (`control.jsonl` line 701, `seq:1979`):
```json
{"trace_v":1,"rec":"control","seq":1979,"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","captured_at":"2026-07-04T07:25:21Z","event":"PostToolUse","permission_mode":"bypassPermissions",
 "raw":{"...":"...","tool_name":"Read","tool_input":{"file_path":"...vite.config.ts"},"tool_response":{"type":"text","file":{"filePath":"...vite.config.ts","content":"import { defineConfig } from 'vite'\n...","numLines":8}},"tool_use_id":"toolu_01EvKVnjCZKNPCVuibvHx4UZ","duration_ms":34}}
```

→ two DashEvents (Inspector pairs them client-side by `raw.tool_use_id`, which the adapter does not need to hoist to a top-level field — no present need, avoids a speculative field):
```json
{
  "schemaV":1,"sink":"legacy","sessionId":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa",
  "seq":1978,"ts":"2026-07-04T07:25:19Z","kind":"hook","event":"PreToolUse",
  "toolName":"Read","cwd":"C:\\Users\\me\\dev\\harness\\client","permissionMode":"bypassPermissions",
  "agent":{"id":null,"depth":0,"parentToolUseId":null},"idx":null,"source":null,
  "raw":{"...":"...","tool_name":"Read","tool_input":{"file_path":"...vite.config.ts"},"tool_use_id":"toolu_01EvKVnjCZKNPCVuibvHx4UZ"}
}
```
```json
{
  "schemaV":1,"sink":"legacy","sessionId":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa",
  "seq":1979,"ts":"2026-07-04T07:25:21Z","kind":"hook","event":"PostToolUse",
  "toolName":"Read","cwd":"C:\\Users\\me\\dev\\harness\\client","permissionMode":"bypassPermissions",
  "agent":{"id":null,"depth":0,"parentToolUseId":null},"idx":null,"source":null,
  "raw":{"...":"...","tool_response":{"type":"text","file":{"filePath":"...vite.config.ts","numLines":8}},"tool_use_id":"toolu_01EvKVnjCZKNPCVuibvHx4UZ","duration_ms":34}
}
```
Note: this is the *only* place true `tool_input`/`tool_response` payloads live in the legacy sink. The transcript (`events.jsonl`) also carries `hook_success` attachment lines for the same tool call (e.g. `seq:237`/`239` for a `Write`), but those are breadcrumbs only — `stdout`/`stderr`/`exitCode`/`durationMs` of the *hook script itself*, not the tool's own arguments/result. Both are real, both map to `kind:"hook"` vs `kind:"line"` respectively; the Inspector's tool-I/O view must read from the `control.jsonl`-sourced `kind:"hook"` events, not the transcript attachment lines.

### 3.4 Thinking line

Input (`events.jsonl` line 165, `seq:241`, `raw` shown parsed):
```json
{"trace_v":1,"rec":"line","seq":241,"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","captured_at":"2026-07-04T03:08:45Z",
 "source":{"kind":"session","path":"...dd5c43dc-3158-4d91-bacc-24a1457ba1fa.jsonl","offset":429627,"len":2639,"agent_id":null,"spawn_depth":0,"parent_tool_use_id":null},
 "raw":{"parentUuid":"93dddef5-cbea-4321-9558-51e0c250cfc8","isSidechain":false,
        "message":{"model":"claude-fable-5","role":"assistant","content":[{"type":"thinking","thinking":"","signature":"CAISvwcKYg..."}],"...":"..."},
        "type":"assistant","uuid":"4401e537-3b1f-4f2c-a53d-c5aab6cb92ee","cwd":"C:\\Users\\me\\dev\\harness"},
 "idx":{"type":"assistant","uuid":"4401e537-3b1f-4f2c-a53d-c5aab6cb92ee","parentUuid":"93dddef5-cbea-4321-9558-51e0c250cfc8","slug":"use-kb-prime-use-superpowers-shiny-shannon","isSidechain":false}}
```

→ DashEvent:
```json
{
  "schemaV":1,"sink":"legacy","sessionId":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa",
  "seq":241,"ts":"2026-07-04T03:08:45Z","kind":"line","event":"assistant",
  "toolName":null,"cwd":"C:\\Users\\me\\dev\\harness","permissionMode":null,
  "agent":{"id":null,"depth":0,"parentToolUseId":null},
  "idx":{"type":"assistant","uuid":"4401e537-3b1f-4f2c-a53d-c5aab6cb92ee","parentUuid":"93dddef5-cbea-4321-9558-51e0c250cfc8","slug":"use-kb-prime-use-superpowers-shiny-shannon","isSidechain":false},
  "source":{"path":"...dd5c43dc-3158-4d91-bacc-24a1457ba1fa.jsonl","offset":429627,"len":2639,"lineNo":null},
  "raw":{"parentUuid":"93dddef5-cbea-4321-9558-51e0c250cfc8","isSidechain":false,"message":{"model":"claude-fable-5","role":"assistant","content":[{"type":"thinking","thinking":"","signature":"CAISvwcKYg..."}]},"type":"assistant","uuid":"4401e537-3b1f-4f2c-a53d-c5aab6cb92ee","cwd":"C:\\Users\\me\\dev\\harness"}
}
```
Important nuance: `DashEvent.event` is `"assistant"` here, **not** `"thinking"`. A single `rec:"line"` assistant record can carry multiple `message.content[]` blocks (this exact session shows `thinking` at seq 241, then a plain `text` block at seq 242, then a `tool_use` block at seq 243, all as *separate* transcript lines sharing one `message.id`). `kind:"line"` + `event:"assistant"` narrows to "an assistant turn fragment"; the frontend's thinking-lane renderer must additionally inspect `raw.message.content[*].type === "thinking"` to distinguish it. No dedicated `DashEvent.event:"thinking"` value is introduced — that would require the adapter to fork one `raw` record into multiple synthetic DashEvents, which is unneeded complexity the transcript format itself doesn't require (content-block granularity belongs to the renderer, not the wire event). Also note the `thinking` text itself is empty with only a `signature` present — this is Claude Code's normal redacted-thinking wire behavior, not a capture defect.

### 3.5 SessionEnd (control) + manifest (REST, not SSE)

Input (`control.jsonl` line 3473, `seq:9187`):
```json
{"trace_v":1,"rec":"control","seq":9187,"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","captured_at":"2026-07-05T20:51:40Z","event":"SessionEnd","reason":"prompt_input_exit",
 "raw":{"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","cwd":"C:\\Users\\me\\dev\\harness","prompt_id":"2cfb22d5-be3a-4171-af39-cb2982ef935a","hook_event_name":"SessionEnd","reason":"prompt_input_exit"}}
```

→ DashEvent:
```json
{
  "schemaV":1,"sink":"legacy","sessionId":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa",
  "seq":9187,"ts":"2026-07-05T20:51:40Z","kind":"hook","event":"SessionEnd",
  "toolName":null,"cwd":"C:\\Users\\me\\dev\\harness","permissionMode":null,
  "agent":{"id":null,"depth":0,"parentToolUseId":null},"idx":null,"source":null,
  "raw":{"session_id":"dd5c43dc-3158-4d91-bacc-24a1457ba1fa","cwd":"C:\\Users\\me\\dev\\harness","prompt_id":"2cfb22d5-be3a-4171-af39-cb2982ef935a","hook_event_name":"SessionEnd","reason":"prompt_input_exit"}
}
```
Note the session's `manifest.json` (`schema_version`, `seq:9207` high-water mark, `sources` map of session+subagent files with offsets/lineage) is **never** itself turned into a `DashEvent` — it is not tailed as a stream at all. It is exposed exclusively via the REST companion `GET /api/sessions/:id/manifest` (see sse-protocol.md §5). The SSE protocol's `manifest` named event is a small, separate push (`{sessionId, seq}`) telling the client "manifest changed, refetch it" — never the manifest body itself.

## 4. Summary of what changed vs the Phase-1/plan assumption

- Legacy has 3 `rec` kinds, not 2 (`control` added) → maps to `kind:"hook"`.
- Legacy `seq` spans two physical files, not one — replay must merge-sort.
- Legacy `raw` is string-or-object depending on `rec` — must normalize.
- tracecap's envelope-level schema carries **no** lineage or transcript-idx fields as originally shipped (corrected 2026-07-07: there is no `manifest.json.sources[]` join target in tracecap — that shape belongs to the legacy sink only). Phase 3's A0 lane (`architecture.md` §3 item 1) adds a tailer enhancement that stamps `agent_id`/`spawn_depth`/`parent_tool_use_id` onto the tail envelope directly, derived from the sidechain filename plus its on-disk `.meta.json` sidecar (both already present today, just previously unparsed). Once that lands, the adapter's lineage handling is a straight passthrough for both sinks — read the fields off the envelope — and `idx` is still derived from `raw` directly for both sinks, unchanged. The two sinks converge to the same adapter logic, now for the correct reason (envelope passthrough) rather than the original incorrect one (a nonexistent manifest join).
