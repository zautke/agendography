import { memo, type ReactNode } from "react";
import type { DashEvent } from "../../types/dashEvent";
import type { SessionKey } from "../../lib/sessionKey";
import { useSessionState } from "../../stores/hooks";
import { Badge, DepthChip } from "../shared/Badge";
import { StatusDot } from "../shared/StatusDot";
import { formatClock, elapsedSince } from "../../lib/time";
import { toolParamPreview } from "../../lib/raw";

interface RowShellProps {
  seq: number;
  ts: string;
  selected: boolean;
  onClick?: () => void;
  children: ReactNode;
  tint?: "thinking" | "tool" | "none";
}

function RowShell({ seq, ts, selected, onClick, children, tint = "none" }: RowShellProps) {
  const tintClass =
    tint === "thinking"
      ? "border-l-2 border-l-[var(--color-lane-thinking-border)] bg-[var(--color-lane-thinking-bg)]"
      : tint === "tool"
        ? "border-l-2 border-l-[var(--color-lane-tool-border)] bg-[var(--color-lane-tool-bg)]"
        : "border-l-2 border-l-transparent";

  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-start gap-3 px-4 py-1.5 text-left text-[13px] leading-[var(--line-height-normal)] ${tintClass} ${
        selected ? "bg-[var(--color-bg-tertiary)] outline outline-1 outline-[var(--color-border-focus)] -outline-offset-1" : "hover:bg-[var(--color-bg-secondary)]"
      }`}
    >
      <span className="w-14 shrink-0 select-none font-mono text-[10px] text-[var(--color-text-tertiary)]">{formatClock(ts)}</span>
      <span className="w-10 shrink-0 select-none font-mono text-[10px] text-[var(--color-text-tertiary)]">#{seq}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  );
}

interface SelectableRowProps {
  isSelected: boolean;
  onSelect: (seq: number) => void;
}

export const TextRow = memo(function TextRow({ evt, text, isSelected, onSelect }: { evt: DashEvent; text: string } & SelectableRowProps) {
  return (
    <RowShell seq={evt.seq} ts={evt.ts} selected={isSelected} onClick={() => onSelect(evt.seq)}>
      <p className="whitespace-pre-wrap text-[var(--color-text-primary)]">{text}</p>
    </RowShell>
  );
});

export const ThinkingBlockRow = memo(function ThinkingBlockRow({
  evt,
  blocks,
  isSelected,
  onSelect,
}: {
  evt: DashEvent;
  blocks: Array<{ thinking: string; signature: string | null }>;
} & SelectableRowProps) {
  return (
    <RowShell seq={evt.seq} ts={evt.ts} selected={isSelected} tint="thinking" onClick={() => onSelect(evt.seq)}>
      <div className="flex items-center gap-2">
        <Badge tone="thinking">Thinking</Badge>
      </div>
      {blocks.map((b, i) =>
        b.thinking ? (
          <p key={i} className="mt-1 whitespace-pre-wrap italic text-[var(--color-text-secondary)]">
            {b.thinking}
          </p>
        ) : (
          <p key={i} className="mt-1 font-mono text-xs text-[var(--color-text-tertiary)]">
            [redacted thinking — signed]
          </p>
        ),
      )}
    </RowShell>
  );
});

export const AttachmentRow = memo(function AttachmentRow({
  evt,
  attachmentType,
  isSelected,
  onSelect,
}: {
  evt: DashEvent;
  attachmentType: string | null;
} & SelectableRowProps) {
  return (
    <RowShell seq={evt.seq} ts={evt.ts} selected={isSelected} onClick={() => onSelect(evt.seq)}>
      <span className="font-mono text-xs text-[var(--color-text-tertiary)]">
        {attachmentType ?? "attachment"}
      </span>
    </RowShell>
  );
});

export const MarkerRow = memo(function MarkerRow({ evt, onSelect }: { evt: DashEvent; onSelect: (seq: number) => void }) {
  return (
    <button
      type="button"
      onClick={() => onSelect(evt.seq)}
      className="flex w-full items-center gap-2 px-4 py-1 text-[11px] text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]"
    >
      <span className="h-px flex-1 bg-[var(--color-border-secondary)]" />
      <span className="font-mono uppercase tracking-[var(--letter-spacing-wide)]">{evt.event ?? "marker"}</span>
      <span className="h-px flex-1 bg-[var(--color-border-secondary)]" />
    </button>
  );
});

export const SystemRow = memo(function SystemRow({ evt, isSelected, onSelect }: { evt: DashEvent } & SelectableRowProps) {
  return (
    <RowShell seq={evt.seq} ts={evt.ts} selected={isSelected} onClick={() => onSelect(evt.seq)}>
      <span className="font-mono text-xs text-[var(--color-text-tertiary)]">{evt.event ?? "system"}</span>
    </RowShell>
  );
});

export const ToolRow = memo(function ToolRow({
  sessionKey,
  toolUseId,
  isSelected,
  onSelect,
}: {
  sessionKey: SessionKey;
  toolUseId: string;
  isSelected: boolean;
  onSelect: (toolUseId: string) => void;
}) {
  const pair = useSessionState(sessionKey, (s) => s.toolPairs.get(toolUseId));
  if (!pair) return null;
  const preview = toolParamPreview(pair.toolName, pair.pre.raw);

  return (
    <RowShell seq={pair.pre.seq} ts={pair.pre.ts} selected={isSelected} tint="tool" onClick={() => onSelect(toolUseId)}>
      <div className="flex items-center gap-2">
        <StatusDot status={pair.status} pulse={pair.status === "running"} />
        <Badge tone="tool">{pair.toolName ?? "tool"}</Badge>
        <span className="min-w-0 truncate font-mono text-xs text-[var(--color-text-secondary)]">{preview}</span>
        {pair.durationMs !== null && (
          <span className="ml-auto shrink-0 font-mono text-[10px] text-[var(--color-text-tertiary)]">{pair.durationMs}ms</span>
        )}
      </div>
    </RowShell>
  );
});

export const TaskCardRow = memo(function TaskCardRow({
  sessionKey,
  toolUseId,
  onOpen,
}: {
  sessionKey: SessionKey;
  toolUseId: string;
  onOpen: (toolUseId: string) => void;
}) {
  const card = useSessionState(sessionKey, (s) => s.taskCards.get(toolUseId));
  if (!card) return null;

  return (
    <div className="px-4 py-1.5">
      <button
        type="button"
        onClick={() => onOpen(toolUseId)}
        className="flex w-full items-center gap-3 rounded-[var(--border-radius-md)] border border-[var(--color-border-primary)] bg-[var(--color-bg-secondary)] px-3 py-2 text-left hover:border-[var(--color-accent-primary)]"
      >
        <StatusDot status={card.status} pulse={card.status === "running"} />
        <Badge tone="accent">{card.agentType ?? "subagent"}</Badge>
        <DepthChip depth={card.depth} />
        <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--color-text-primary)]">
          {card.lastAssistantMessage ?? card.description ?? "running…"}
        </span>
        <span className="shrink-0 font-mono text-[10px] text-[var(--color-text-tertiary)]">
          {elapsedSince(card.startedAt, card.endedAt)}
        </span>
      </button>
    </div>
  );
});
