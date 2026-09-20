import type { DashEvent } from "../types/dashEvent";
import { attachmentTypeOf, textBlocksOf, thinkingBlocksOf, toolUseIdOf } from "./raw";

/** One row in a virtualized lane. Derived client-side from a slice of
 *  DashEvents — never a wire type. PreToolUse/PostToolUse pairs and Task
 *  invocations fold to a single row keyed by tool_use_id (ux-plan.md (a));
 *  the row's live status comes from the session store's toolPairs/taskCards
 *  maps, not from this item itself, so the item object can stay a stable,
 *  primitive-keyed reference across recomputes. */
export type LaneItem =
  | { kind: "task"; key: string; seq: number; toolUseId: string }
  | { kind: "tool"; key: string; seq: number; toolUseId: string }
  | { kind: "thinking"; key: string; seq: number; evt: DashEvent; blocks: Array<{ thinking: string; signature: string | null }> }
  | { kind: "text"; key: string; seq: number; evt: DashEvent; text: string }
  | { kind: "attachment"; key: string; seq: number; evt: DashEvent; attachmentType: string | null }
  | { kind: "marker"; key: string; seq: number; evt: DashEvent }
  | { kind: "system"; key: string; seq: number; evt: DashEvent };

export function buildLaneItems(events: DashEvent[]): LaneItem[] {
  const items: LaneItem[] = [];
  const seenToolUseIds = new Set<string>();

  for (const evt of events) {
    if (evt.kind === "marker") {
      items.push({ kind: "marker", key: `m-${evt.seq}`, seq: evt.seq, evt });
      continue;
    }

    if (evt.kind === "hook") {
      const toolUseId = toolUseIdOf(evt.raw);
      if (evt.toolName === "Task" && toolUseId) {
        if (evt.event === "PreToolUse" && !seenToolUseIds.has(toolUseId)) {
          seenToolUseIds.add(toolUseId);
          items.push({ kind: "task", key: `task-${toolUseId}`, seq: evt.seq, toolUseId });
        }
        continue;
      }
      if (evt.toolName && toolUseId) {
        if (!seenToolUseIds.has(toolUseId) && (evt.event === "PreToolUse" || evt.event === "PostToolUse")) {
          seenToolUseIds.add(toolUseId);
          items.push({ kind: "tool", key: `tool-${toolUseId}`, seq: evt.seq, toolUseId });
        }
        continue;
      }
      items.push({ kind: "system", key: `sys-${evt.seq}`, seq: evt.seq, evt });
      continue;
    }

    if (evt.kind === "line") {
      const attachmentType = attachmentTypeOf(evt.raw);
      if (evt.event === "attachment" || attachmentType) {
        items.push({ kind: "attachment", key: `att-${evt.seq}`, seq: evt.seq, evt, attachmentType });
        continue;
      }
      const thinking = thinkingBlocksOf(evt.raw);
      if (thinking.length > 0) {
        items.push({ kind: "thinking", key: `think-${evt.seq}`, seq: evt.seq, evt, blocks: thinking });
        continue;
      }
      const texts = textBlocksOf(evt.raw);
      if (texts.length > 0) {
        items.push({ kind: "text", key: `text-${evt.seq}`, seq: evt.seq, evt, text: texts.join("\n\n") });
        continue;
      }
      // Other line shapes (bare user prompts, tool_use-only fragments — the
      // hook Pre/Post pair already renders that call, per adapter-schema.md
      // §3.3) carry nothing distinct to show as their own row.
      continue;
    }
  }

  return items;
}
