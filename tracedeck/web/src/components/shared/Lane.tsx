import { useCallback, useEffect, useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { DashEvent } from "../../types/dashEvent";
import type { SessionKey } from "../../lib/sessionKey";
import type { FollowState, Selection } from "../../stores/sessionStore";
import { buildLaneItems, type LaneItem } from "../../lib/laneItems";
import {
  AttachmentRow,
  MarkerRow,
  SystemRow,
  TaskCardRow,
  TextRow,
  ThinkingBlockRow,
  ToolRow,
} from "../EventLane/Rows";

const SCROLL_PAUSE_THRESHOLD_PX = 48;
const ESTIMATED_ROW_HEIGHT = 34;

export interface LaneProps {
  sessionKey: SessionKey;
  events: DashEvent[];
  follow: FollowState;
  newSinceCount: number | null;
  scrubSeq: number | null;
  selected: Selection;
  onSelectSeq: (seq: number) => void;
  onSelectToolUseId: (toolUseId: string) => void;
  onOpenTask: (toolUseId: string) => void;
  onSetFollow: (next: FollowState) => void;
  onJumpToLive: () => void;
}

/** Virtualized event lane shared by the main `EventLane` and every
 *  `AgentLanes` slide-over instance — same follow/pause/scrub state machine
 *  and row rendering either way (ux-plan.md (a)/(b)), only the input `events`
 *  slice differs. Row components (ToolRow/TaskCardRow) already read their own
 *  live status from the session store via narrow selectors, so appending one
 *  event never re-renders unaffected historical rows. */
export function Lane({
  sessionKey,
  events,
  follow,
  newSinceCount,
  scrubSeq,
  selected,
  onSelectSeq,
  onSelectToolUseId,
  onOpenTask,
  onSetFollow,
  onJumpToLive,
}: LaneProps) {
  const parentRef = useRef<HTMLDivElement>(null);
  const items = useMemo(() => buildLaneItems(events), [events]);

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    overscan: 12,
  });

  const itemsLenRef = useRef(items.length);
  useEffect(() => {
    const grew = items.length > itemsLenRef.current;
    itemsLenRef.current = items.length;
    if (grew && follow === "live") {
      virtualizer.scrollToIndex(items.length - 1, { align: "end" });
    }
  }, [items.length, follow, virtualizer]);

  useEffect(() => {
    if (scrubSeq === null) return;
    const idx = items.findIndex((it) => it.seq === scrubSeq);
    if (idx >= 0) virtualizer.scrollToIndex(idx, { align: "center" });
  }, [scrubSeq, items, virtualizer]);

  const handleScroll = useCallback(() => {
    const el = parentRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom > SCROLL_PAUSE_THRESHOLD_PX) {
      if (follow === "live") onSetFollow("paused");
    } else if (follow === "paused") {
      onJumpToLive();
    }
  }, [follow, onSetFollow, onJumpToLive]);

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <div className="relative h-full min-h-0">
      <div ref={parentRef} onScroll={handleScroll} className="h-full overflow-auto">
        <div style={{ height: virtualizer.getTotalSize(), width: "100%", position: "relative" }}>
          {virtualItems.map((vRow) => {
            const item = items[vRow.index];
            if (!item) return null;
            return (
              <div
                key={item.key}
                data-index={vRow.index}
                ref={virtualizer.measureElement}
                style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${vRow.start}px)` }}
              >
                <LaneRow
                  sessionKey={sessionKey}
                  item={item}
                  selected={selected}
                  onSelectSeq={onSelectSeq}
                  onSelectToolUseId={onSelectToolUseId}
                  onOpenTask={onOpenTask}
                />
              </div>
            );
          })}
        </div>
      </div>
      {follow === "paused" && newSinceCount !== null && newSinceCount > 0 && (
        <button
          type="button"
          onClick={onJumpToLive}
          className="absolute bottom-3 right-3 flex items-center gap-2 rounded-[var(--border-radius-full)] border border-[var(--color-accent-primary)]/50 bg-[var(--color-bg-tertiary)] px-3 py-1.5 text-[12px] font-medium text-[var(--color-accent-primary)] shadow-[var(--shadow-md)] hover:bg-[var(--color-bg-secondary)]"
        >
          ● {newSinceCount} new — Jump to live
        </button>
      )}
    </div>
  );
}

function LaneRow({
  sessionKey,
  item,
  selected,
  onSelectSeq,
  onSelectToolUseId,
  onOpenTask,
}: {
  sessionKey: SessionKey;
  item: LaneItem;
  selected: Selection;
  onSelectSeq: (seq: number) => void;
  onSelectToolUseId: (toolUseId: string) => void;
  onOpenTask: (toolUseId: string) => void;
}) {
  switch (item.kind) {
    case "task":
      return <TaskCardRow sessionKey={sessionKey} toolUseId={item.toolUseId} onOpen={onOpenTask} />;
    case "tool":
      return (
        <ToolRow
          sessionKey={sessionKey}
          toolUseId={item.toolUseId}
          isSelected={selected?.kind === "toolcall" && selected.toolUseId === item.toolUseId}
          onSelect={onSelectToolUseId}
        />
      );
    case "thinking":
      return (
        <ThinkingBlockRow
          evt={item.evt}
          blocks={item.blocks}
          isSelected={selected?.kind === "event" && selected.seq === item.seq}
          onSelect={onSelectSeq}
        />
      );
    case "text":
      return (
        <TextRow
          evt={item.evt}
          text={item.text}
          isSelected={selected?.kind === "event" && selected.seq === item.seq}
          onSelect={onSelectSeq}
        />
      );
    case "attachment":
      return (
        <AttachmentRow
          evt={item.evt}
          attachmentType={item.attachmentType}
          isSelected={selected?.kind === "event" && selected.seq === item.seq}
          onSelect={onSelectSeq}
        />
      );
    case "marker":
      return <MarkerRow evt={item.evt} onSelect={onSelectSeq} />;
    case "system":
      return (
        <SystemRow
          evt={item.evt}
          isSelected={selected?.kind === "event" && selected.seq === item.seq}
          onSelect={onSelectSeq}
        />
      );
  }
}
