import { useCallback, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router";
import { EventLane } from "../components/EventLane/EventLane";
import { AgentLanes } from "../components/AgentLanes/AgentLanes";
import { Inspector } from "../components/Inspector/Inspector";
import { MarkerTimeline } from "../components/MarkerTimeline/MarkerTimeline";
import { ActivityStrip } from "../components/ActivityStrip/ActivityStrip";
import { Waterfall } from "../components/Waterfall/Waterfall";
import { useScopedSessionStream } from "../lib/sessionStream";
import { USE_MOCK } from "../lib/bootstrap";

type ViewMode = "lanes" | "timeline";

/** `/session/:sessionKey` — Lanes + Inspector (default) or Timeline + Inspector
 *  (toggle), per ux-plan.md routes table. Owns the AgentLanes slide-over
 *  stack (one entry per nested Task card opened, ux-plan.md (a)) and the one
 *  Lanes/Timeline segmented control (e). Selection itself lives in the
 *  per-session store, not here — Inspector, EventLane, AgentLanes, and
 *  Waterfall all read/write the same `selected` field (ux-plan.md (c)). */
export function SessionPage() {
  const { sessionKey: rawKey } = useParams();
  const navigate = useNavigate();
  const [mode, setMode] = useState<ViewMode>("lanes");
  const [agentStack, setAgentStack] = useState<string[]>([]);

  const onOpenTask = useCallback((toolUseId: string) => {
    setAgentStack((stack) => (stack[stack.length - 1] === toolUseId ? stack : [...stack, toolUseId]));
  }, []);
  const onBackAgent = useCallback(() => setAgentStack((stack) => stack.slice(0, -1)), []);
  const onCloseAgent = useCallback(() => setAgentStack([]), []);

  // Computed before any early return — hooks below must run unconditionally.
  const sessionKey = rawKey ? decodeURIComponent(rawKey) : "";

  // Owns the one scoped /api/stream connection for this session (QG1 fix —
  // an unscoped connection replays every session's history on every
  // connect; this hook pins every other known session at its current
  // cursor first, see sessionStream.ts). Skipped in mock mode, where
  // startMockStream already feeds this session's store directly.
  useScopedSessionStream(sessionKey, Boolean(rawKey) && !USE_MOCK);

  if (!rawKey) {
    return <div className="p-6 text-[13px] text-[var(--color-text-tertiary)]">Invalid session.</div>;
  }
  const topAgentToolUseId = agentStack[agentStack.length - 1] ?? null;

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-10 shrink-0 items-center gap-3 border-b border-[var(--color-border-primary)] bg-[var(--color-bg-secondary)] px-4">
        <button
          type="button"
          onClick={() => {
            void navigate("/");
          }}
          className="text-[13px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
        >
          ← Sessions
        </button>
        <span className="truncate font-mono text-[11px] text-[var(--color-text-tertiary)]">{sessionKey}</span>
        <div className="ml-auto flex shrink-0 overflow-hidden rounded-[var(--border-radius-md)] border border-[var(--color-border-primary)]">
          <ModeButton active={mode === "lanes"} onClick={() => setMode("lanes")}>
            Lanes
          </ModeButton>
          <ModeButton active={mode === "timeline"} onClick={() => setMode("timeline")}>
            Timeline
          </ModeButton>
        </div>
      </header>

      <MarkerTimeline sessionKey={sessionKey} />
      <ActivityStrip sessionKey={sessionKey} />

      <div className="relative min-h-0 flex-1">
        <div className="flex h-full min-h-0">
          <div className="min-w-0 flex-1 border-r border-[var(--color-border-primary)]">
            {mode === "lanes" ? (
              <EventLane sessionKey={sessionKey} onOpenTask={onOpenTask} />
            ) : (
              <Waterfall sessionKey={sessionKey} />
            )}
          </div>
          <div className="w-[360px] shrink-0">
            <Inspector sessionKey={sessionKey} onOpenTask={onOpenTask} />
          </div>
        </div>

        {topAgentToolUseId && (
          <AgentLanes
            sessionKey={sessionKey}
            toolUseId={topAgentToolUseId}
            hasParent={agentStack.length > 1}
            onBack={onBackAgent}
            onClose={onCloseAgent}
            onOpenTask={onOpenTask}
          />
        )}
      </div>
    </div>
  );
}

function ModeButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-3 py-1 text-[12px] font-medium ${
        active
          ? "bg-[var(--color-bg-tertiary)] text-[var(--color-text-primary)]"
          : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
      }`}
    >
      {children}
    </button>
  );
}
