import { useCallback, useMemo } from "react";
import type { SessionKey } from "../../lib/sessionKey";
import type { FollowState } from "../../stores/sessionStore";
import { getSessionActions, useSessionState } from "../../stores/hooks";
import { Lane } from "../shared/Lane";

/** Main lane — renders only `spawn_depth: 0` events, full width (ux-plan.md
 *  (a)). Every `Task` invocation folds to a subagent card; opening one is
 *  handled by the parent page (SessionPage), which owns the AgentLanes
 *  slide-over stack. */
export function EventLane({
  sessionKey,
  onOpenTask,
}: {
  sessionKey: SessionKey;
  onOpenTask: (toolUseId: string) => void;
}) {
  const allEvents = useSessionState(sessionKey, (s) => s.events);
  const follow = useSessionState(sessionKey, (s) => s.follow);
  const newSinceCount = useSessionState(sessionKey, (s) => s.newSinceCount);
  const scrubSeq = useSessionState(sessionKey, (s) => s.scrubSeq);
  const selected = useSessionState(sessionKey, (s) => s.selected);

  const mainEvents = useMemo(() => allEvents.filter((e) => e.agent.depth === 0), [allEvents]);

  const onSelectSeq = useCallback((seq: number) => getSessionActions(sessionKey).select({ kind: "event", seq }), [sessionKey]);
  const onSelectToolUseId = useCallback(
    (toolUseId: string) => getSessionActions(sessionKey).select({ kind: "toolcall", toolUseId }),
    [sessionKey],
  );
  const onSetFollow = useCallback((next: FollowState) => getSessionActions(sessionKey).setFollow(next), [sessionKey]);
  const onJumpToLive = useCallback(() => getSessionActions(sessionKey).jumpToLive(), [sessionKey]);

  return (
    <Lane
      sessionKey={sessionKey}
      events={mainEvents}
      follow={follow}
      newSinceCount={newSinceCount}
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
