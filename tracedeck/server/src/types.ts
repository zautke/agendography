// DashEvent normalized envelope. Verbatim per
// docs/blackboard/tracedeck/phase-2/contracts/adapter-schema.md §1 — frozen, do not
// add speculative fields.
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
  schemaV: z.literal(1),
  sink: z.enum(["tracecap", "legacy"]),
  sessionId: z.string(),
  seq: z.number().int().min(0),
  ts: z.string(),
  kind: z.enum(["hook", "line", "marker", "stream"]),
  event: z.string().nullable(),
  toolName: z.string().nullable(),
  cwd: z.string().nullable(),
  permissionMode: z.string().nullable(),
  agent: AgentLineage,
  idx: TranscriptIdx.nullable(),
  source: SourceRef.nullable(),
  raw: z.unknown(),
});
export type DashEvent = z.infer<typeof DashEvent>;

export type Sink = "tracecap" | "legacy";

/** session-list SSE payload / GET /api/sessions REST body, per sse-protocol.md §5-6. */
export interface SessionInfo {
  sink: Sink;
  sessionId: string;
  status: "live" | "ended";
  lastSeq: number;
  cwd: string | null;
  startedAt: string | null;
  lastTs: string | null;
  agentKind: string | null;
}
