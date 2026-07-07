import { useCallback } from "react";
import type { DashEvent } from "../../types/dashEvent";
import type { SessionKey } from "../../lib/sessionKey";
import type { FollowState } from "../../stores/sessionStore";
import { getSessionActions, useSessionState } from "../../stores/hooks";
import { Lane } from "../shared/Lane";
import { Badge, DepthChip } from "../shared/Badge";
import { StatusDot } from "../shared/StatusDot";

const EMPTY_EVENTS: DashEvent[] = [];

/** Slide-over panel for one subagent's own lane, keyed by its Task
 *  `toolUseId` (ux-plan.md (a)). `SessionPage` owns a stack of these so a
 *  sub-subagent's card opens a second panel "one level in", not a wider
 *  column — this component renders exactly one level of that stack. */
export function AgentLanes({
  sessionKey,
  toolUseId,
  hasParent,
  onBack,
  onClose,
  onOpenTask,
}: {
  sessionKey: SessionKey;
  toolUseId: string;
  hasParent: boolean;
  onBack: () => void;
  onClose: () => void;
  onOpenTask: (toolUseId: string) => void;
}) {
  const card = useSessionState(sessionKey, (s) => s.taskCards.get(toolUseId));

  if (!card) return null;

  return (
    <div className="absolute inset-y-0 right-0 z-20 flex w-[55%] min-w-[420px] flex-col border-l border-[var(--color-border-primary)] bg-[var(--color-bg-primary)] shadow-[var(--shadow-lg)]">
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--color-border-primary)] px-3">
        {hasParent && (
          <button type="button" onClick={onBack} className="text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]" aria-label="Back">
            ←
          </button>
        )}
        <StatusDot status={card.status} pulse={card.status === "running"} />
        <Badge tone="accent">{card.agentType ?? "subagent"}</Badge>
        <DepthChip depth={card.depth} />
        <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--color-text-primary)]">
          {card.description ?? card.lastAssistantMessage ?? "running…"}
        </span>
        <button type="button" onClick={onClose} className="text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]" aria-label="Close">
          ×
        </button>
      </header>
      <div className="min-h-0 flex-1">
        {card.agentId ? (
          <AgentLanesBody sessionKey={sessionKey} agentId={card.agentId} onOpenTask={onOpenTask} />
        ) : (
          <div className="p-4 text-[13px] text-[var(--color-text-tertiary)]">Waiting for subagent transcript…</div>
        )}
      </div>
    </div>
  );
}

function AgentLanesBody({
  sessionKey,
  agentId,
  onOpenTask,
}: {
  sessionKey: SessionKey;
  agentId: string;
  onOpenTask: (toolUseId: string) => void;
}) {
  const events = useSessionState(sessionKey, (s) => s.agentEvents.get(agentId) ?? EMPTY_EVENTS);
  const follow = useSessionState(sessionKey, (s) => s.agentFollow.get(agentId) ?? "live");
  const scrubSeq = useSessionState(sessionKey, (s) => s.scrubSeq);
  const selected = useSessionState(sessionKey, (s) => s.selected);

  const onSelectSeq = useCallback((seq: number) => getSessionActions(sessionKey).select({ kind: "event", seq }), [sessionKey]);
  const onSelectToolUseId = useCallback(
    (toolUseId: string) => getSessionActions(sessionKey).select({ kind: "toolcall", toolUseId }),
    [sessionKey],
  );
  const onSetFollow = useCallback(
    (next: FollowState) => getSessionActions(sessionKey).setAgentFollow(agentId, next),
    [sessionKey, agentId],
  );
  const onJumpToLive = useCallback(
    () => getSessionActions(sessionKey).setAgentFollow(agentId, "live"),
    [sessionKey, agentId],
  );

  return (
    <Lane
      sessionKey={sessionKey}
      events={events}
      follow={follow}
      newSinceCount={null}
      scrubSeq={scrubSeq}
      selected={selected}
      onSelectSeq={onSelectSeq}
      onSelectToolUseId={onSelectToolUseId}
      onOpenTask={onOpenTask}
      onSetFollow={onSetFollow}
      onJumpToLive={onJumpToLive}
    />
  );
}
