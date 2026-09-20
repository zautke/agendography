// Normalizes both sink envelopes into DashEvent. Mapping rules are verbatim from
// docs/blackboard/tracedeck/phase-2/contracts/adapter-schema.md (read against real
// data, 5 worked examples) — do not deviate without a new ADR.
import { AgentLineage, DashEvent, SourceRef, TranscriptIdx } from "./types.js";

function asRecord(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {};
}
function asString(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}
function asNumber(v: unknown): number | null {
  return typeof v === "number" ? v : null;
}
function asBoolean(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}

/** Parses one JSON line; returns null (does not throw) on malformed input so a
 *  single corrupt line never takes down the tailer. */
export function parseJsonLine(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  try {
    const v: unknown = JSON.parse(trimmed);
    return v !== null && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function deriveIdxFromRaw(raw: unknown): TranscriptIdx | null {
  const r = asRecord(raw);
  if (!("uuid" in r) && !("parentUuid" in r) && !("isSidechain" in r) && !("type" in r)) {
    return null;
  }
  return {
    type: asString(r.type),
    uuid: asString(r.uuid),
    parentUuid: asString(r.parentUuid),
    slug: asString(r.slug),
    isSidechain: asBoolean(r.isSidechain),
  };
}

// ---------------------------------------------------------------------------
// Legacy sink (trace-capture): events.jsonl (rec: marker|line) + control.jsonl
// (rec: control), ONE session-global `seq` counter spanning both files.
// ---------------------------------------------------------------------------

const ROOT_LINEAGE: AgentLineage = { id: null, depth: 0, parentToolUseId: null };

/** A parsed legacy envelope, tagged with which physical file it came from —
 *  needed only for the merge-sort tiebreak (see mergeLegacyEnvelopes). */
export interface LegacyEnvelope {
  file: "events" | "control";
  rec: "marker" | "line" | "control";
  seq: number;
  record: Record<string, unknown>;
}

export function parseLegacyLine(
  text: string,
  file: "events" | "control",
): LegacyEnvelope | null {
  const record = parseJsonLine(text);
  if (record === null) return null;
  const rec = record.rec;
  const seq = record.seq;
  if (rec !== "marker" && rec !== "line" && rec !== "control") return null;
  if (typeof seq !== "number") return null;
  return { file, rec, seq, record };
}

/** Merge-sorts two already-seq-ordered arrays (each individually append-only)
 *  into one seq-ordered array. adapter-schema.md §0 finding 2 / architecture.md
 *  §3 item 2 — legacy `seq` is global across both physical files, so replay
 *  order must interleave them, not iterate either file alone. */
export function mergeLegacyEnvelopes(
  events: LegacyEnvelope[],
  control: LegacyEnvelope[],
): LegacyEnvelope[] {
  const merged: LegacyEnvelope[] = [];
  let i = 0;
  let j = 0;
  while (i < events.length && j < control.length) {
    const e = events[i] as LegacyEnvelope;
    const c = control[j] as LegacyEnvelope;
    if (e.seq <= c.seq) {
      merged.push(e);
      i++;
    } else {
      merged.push(c);
      j++;
    }
  }
  while (i < events.length) merged.push(events[i++] as LegacyEnvelope);
  while (j < control.length) merged.push(control[j++] as LegacyEnvelope);
  return merged;
}

/** Returns null (does not throw) for a record this adapter refuses to turn
 *  into a DashEvent: a missing/non-string session_id (min1 — `String(undefined)`
 *  would otherwise coerce to the literal "undefined") or a negative seq (M1 —
 *  a corrupt/sentinel seq, e.g. tracecap's spill placeholder). Both are logged
 *  and skipped rather than silently manufacturing a malformed DashEvent. */
export function legacyToDashEvent(envelope: LegacyEnvelope): DashEvent | null {
  const env = envelope.record;
  const kind = envelope.rec === "control" ? "hook" : envelope.rec;

  if (envelope.seq < 0) {
    console.warn(`[tracedeck] adapter: skipping legacy record with negative seq ${envelope.seq} (rec=${envelope.rec})`);
    return null;
  }
  const sessionId = asString(env.session_id);
  if (sessionId === null) {
    console.warn(`[tracedeck] adapter: skipping legacy record with missing/invalid session_id (rec=${envelope.rec}, seq=${envelope.seq})`);
    return null;
  }

  // §0 finding 3: raw is a JSON-encoded string for rec:"line", a native object
  // for rec:"control". rec:"marker" carries no inner `raw` key at all — the
  // whole record is the payload (confirmed by worked example 3.1).
  let raw: unknown;
  if (envelope.rec === "marker") {
    raw = env;
  } else {
    const r = env.raw;
    raw = typeof r === "string" ? (parseJsonLine(r) ?? {}) : r;
  }
  const rawObj = asRecord(raw);

  let event: string | null;
  let toolName: string | null = null;
  let cwd: string | null = null;
  let permissionMode: string | null = null;
  let agent: AgentLineage = ROOT_LINEAGE;
  let idx: TranscriptIdx | null = null;
  let source: SourceRef | null = null;

  if (envelope.rec === "marker") {
    event = asString(env.marker);
  } else if (envelope.rec === "control") {
    event = asString(env.event);
    permissionMode = asString(env.permission_mode);
    // legacy's rec:"control" envelope doesn't duplicate tool_name/cwd at the
    // top level (unlike tracecap's hook envelope) — hoist from the parsed raw.
    toolName = asString(rawObj.tool_name);
    cwd = asString(rawObj.cwd);
    const agentId = asString(env.agent_id);
    agent = { id: agentId, depth: agentId !== null ? 1 : 0, parentToolUseId: null };
  } else {
    const i = asRecord(env.idx);
    idx = {
      type: asString(i.type),
      uuid: asString(i.uuid),
      parentUuid: asString(i.parentUuid),
      slug: asString(i.slug),
      isSidechain: asBoolean(i.isSidechain),
    };
    event = idx.type;
    cwd = asString(rawObj.cwd);
    const s = asRecord(env.source);
    source = {
      path: asString(s.path),
      offset: asNumber(s.offset),
      len: asNumber(s.len),
      lineNo: null,
    };
    agent = {
      id: asString(s.agent_id),
      depth: asNumber(s.spawn_depth) ?? 0,
      parentToolUseId: asString(s.parent_tool_use_id),
    };
  }

  return DashEvent.parse({
    schemaV: 1,
    sink: "legacy",
    sessionId,
    seq: envelope.seq,
    ts: asString(env.captured_at) ?? new Date().toISOString(),
    kind,
    event,
    toolName,
    cwd,
    permissionMode,
    agent,
    idx,
    source,
    raw,
  });
}

// ---------------------------------------------------------------------------
// tracecap sink (Plane 1: events.jsonl). Plane 2 (eventstream.jsonl) below.
// ---------------------------------------------------------------------------

export function parseTracecapLine(text: string): Record<string, unknown> | null {
  return parseJsonLine(text);
}

/** Returns null (does not throw) for the same two cases as legacyToDashEvent
 *  above: missing/non-string session_id (min1), or negative seq (M1 — this is
 *  the concrete sentinel this guards against: tracecap's spill placeholder
 *  `seq:-1`, written by trace_entry.py when the sink lock can't be acquired). */
export function tracecapToDashEvent(env: Record<string, unknown>): DashEvent | null {
  const sourceKind = env.source; // "hook" | "tail" | "tracecap"
  const kind = sourceKind === "hook" ? "hook" : sourceKind === "tail" ? "line" : "marker";

  const seq = asNumber(env.seq) ?? 0;
  if (seq < 0) {
    console.warn(`[tracedeck] adapter: skipping tracecap record with negative seq ${seq} (source=${String(sourceKind)})`);
    return null;
  }
  const sessionId = asString(env.session_id);
  if (sessionId === null) {
    console.warn(`[tracedeck] adapter: skipping tracecap record with missing/invalid session_id (seq=${seq})`);
    return null;
  }

  const raw = env.raw ?? {};

  // Lineage: A0 lane stamps agent_id/spawn_depth/parent_tool_use_id directly
  // onto the tail envelope (architecture.md §3 item 1). Plain passthrough —
  // absent (pre-A0, or a root-session record) means root lineage.
  const agentId = asString(env.agent_id);
  const agent: AgentLineage =
    agentId !== null
      ? {
          id: agentId,
          depth: asNumber(env.spawn_depth) ?? 1,
          parentToolUseId: asString(env.parent_tool_use_id),
        }
      : ROOT_LINEAGE;

  let idx: TranscriptIdx | null = null;
  let event = asString(env.event);
  let source: SourceRef | null = null;

  if (kind === "line") {
    idx = deriveIdxFromRaw(raw);
    if (idx?.type) event = idx.type;
    source = {
      path: asString(env.tail_source),
      offset: null,
      len: null,
      lineNo: asNumber(env.tail_lineno),
    };
  }

  return DashEvent.parse({
    schemaV: 1,
    sink: "tracecap",
    sessionId,
    seq,
    ts: asString(env.ts) ?? new Date().toISOString(),
    kind,
    event,
    toolName: asString(env.tool_name),
    cwd: kind === "hook" ? asString(env.cwd) : null,
    permissionMode: kind === "hook" ? asString(env.permission_mode) : null,
    agent,
    idx,
    source,
    raw,
  });
}

/** tracecap Plane 2 (eventstream.jsonl) — a raw tee of an external SSE feed,
 *  no session_id/seq/ts of its own. sessionId is injected from the sink
 *  directory name; seq is the tailer's own 0-based line index, namespaced
 *  separately in the SSE id (`stream:<lineNo>`, sse-protocol.md §2). */
export function tracecapStreamToDashEvent(
  text: string,
  sessionId: string,
  lineNo: number,
  eventstreamPath: string,
  readTimeIso: string,
): DashEvent | null {
  const record = parseJsonLine(text);
  if (record === null) return null;

  const nested = asRecord(record.event);
  const nestedType = asString(nested.type);
  const phase = asString(record.phase);
  const ts = asString(nested.timestamp) ?? readTimeIso;

  return DashEvent.parse({
    schemaV: 1,
    sink: "tracecap",
    sessionId,
    seq: lineNo,
    ts,
    kind: "stream",
    event: nestedType ?? phase,
    toolName: null,
    cwd: null,
    permissionMode: null,
    agent: ROOT_LINEAGE,
    idx: null,
    source: { path: eventstreamPath, offset: null, len: null, lineNo },
    raw: record,
  });
}
