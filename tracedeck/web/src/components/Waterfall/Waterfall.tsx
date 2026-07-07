import { useMemo } from "react";
import type { SessionKey } from "../../lib/sessionKey";
import type { ToolCallPair } from "../../types/dashEvent";
import { getSessionActions, useSessionState } from "../../stores/hooks";
import { Badge, DepthChip } from "../shared/Badge";
import { formatClock } from "../../lib/time";

const ROW_HEIGHT_PX = 30;
const STATUS_BG: Record<ToolCallPair["status"], string> = {
  running: "bg-[var(--color-data-running)]",
  success: "bg-[var(--color-data-success)]",
  failed: "bg-[var(--color-data-failed)]",
};

interface RowSpec {
  agentId: string | null;
  label: string;
  depth: number;
}

/** Session-wide concurrency view — one shared wall-clock x-axis, swimlanes
 *  main-agent-first then subagents in spawn order (ux-plan.md (e)). Hand-
 *  rolled (~150 LOC target, per phase-1 finding: no maintained React
 *  waterfall/gantt library fits this shape). Clicking a bar drives Inspector
 *  through the same selection contract as a lane row. */
export function Waterfall({ sessionKey }: { sessionKey: SessionKey }) {
  const taskCards = useSessionState(sessionKey, (s) => s.taskCards);
  const toolPairs = useSessionState(sessionKey, (s) => s.toolPairs);
  const selected = useSessionState(sessionKey, (s) => s.selected);

  const rows = useMemo<RowSpec[]>(() => {
    const out: RowSpec[] = [{ agentId: null, label: "main", depth: 0 }];
    const seen = new Set<string>();
    for (const card of taskCards.values()) {
      if (card.agentId && !seen.has(card.agentId)) {
        seen.add(card.agentId);
        out.push({ agentId: card.agentId, label: card.agentType ?? "subagent", depth: card.depth });
      }
    }
    return out;
  }, [taskCards]);

  const domain = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    for (const pair of toolPairs.values()) {
      const start = Date.parse(pair.pre.ts);
      const end = pair.post ? Date.parse(pair.post.ts) : start;
      if (start < min) min = start;
      if (end > max) max = end;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return null;
    return { min, max };
  }, [toolPairs]);

  const pairsByRow = useMemo(() => {
    const map = new Map<string | null, ToolCallPair[]>();
    for (const row of rows) map.set(row.agentId, []);
    for (const pair of toolPairs.values()) {
      const rowKey = pair.pre.agent.id ?? null;
      const list = map.get(rowKey);
      if (list) list.push(pair);
    }
    for (const list of map.values()) list.sort((a, b) => Date.parse(a.pre.ts) - Date.parse(b.pre.ts));
    return map;
  }, [rows, toolPairs]);

  if (!domain) {
    return (
      <div className="flex h-full items-center justify-center text-[13px] text-[var(--color-text-tertiary)]">
        No tool calls yet.
      </div>
    );
  }

  const span = domain.max - domain.min;

  return (
    <div className="h-full overflow-auto">
      <div className="min-w-[720px]">
        {rows.map((row) => {
          const pairs = pairsByRow.get(row.agentId) ?? [];
          return (
            <div key={row.agentId ?? "main"} className="flex border-b border-[var(--color-border-secondary)]" style={{ height: ROW_HEIGHT_PX }}>
              <div className="flex w-40 shrink-0 items-center gap-1.5 border-r border-[var(--color-border-secondary)] px-2 text-[11px]">
                <Badge tone={row.agentId ? "accent" : "neutral"}>{row.label}</Badge>
                <DepthChip depth={row.depth} />
              </div>
              <div className="relative min-w-0 flex-1">
                {pairs.map((pair) => {
                  const start = Date.parse(pair.pre.ts);
                  const end = pair.post ? Date.parse(pair.post.ts) : start;
                  const leftPct = ((start - domain.min) / span) * 100;
                  const widthPct = Math.max(0.4, ((end - start) / span) * 100);
                  const isSelected = selected?.kind === "toolcall" && selected.toolUseId === pair.toolUseId;
                  return (
                    <button
                      key={pair.toolUseId}
                      type="button"
                      title={`${pair.toolName ?? "tool"} — ${formatClock(pair.pre.ts)}${pair.durationMs !== null ? ` (${pair.durationMs}ms)` : ""}`}
                      onClick={() => getSessionActions(sessionKey).select({ kind: "toolcall", toolUseId: pair.toolUseId })}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%`, top: 4, height: ROW_HEIGHT_PX - 8 }}
                      className={`absolute rounded-[var(--border-radius-sm)] ${STATUS_BG[pair.status]} ${
                        isSelected ? "outline outline-2 outline-[var(--color-border-focus)]" : "opacity-80 hover:opacity-100"
                      }`}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
