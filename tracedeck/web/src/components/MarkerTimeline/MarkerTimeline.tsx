import { useMemo } from "react";
import type { DashEvent } from "../../types/dashEvent";
import type { SessionKey } from "../../lib/sessionKey";
import { getSessionActions, useSessionState } from "../../stores/hooks";
import { formatClock } from "../../lib/time";

const LIFECYCLE_HOOK_EVENTS = new Set(["SessionStart", "SessionEnd", "SubagentStart", "SubagentStop"]);

function isMarkerlike(evt: DashEvent): boolean {
  if (evt.kind === "marker") return true;
  return evt.kind === "hook" && evt.event !== null && LIFECYCLE_HOOK_EVENTS.has(evt.event);
}

/** Slim horizontal strip above `EventLane` — session start/end,
 *  SubagentStart/Stop, and true `kind:"marker"` records (compaction,
 *  reconcile). Independent of Inspector selection; clicking scrolls+
 *  highlights the lane at that point, forcing `scrubbing` (ux-plan.md (c)). */
export function MarkerTimeline({ sessionKey }: { sessionKey: SessionKey }) {
  const events = useSessionState(sessionKey, (s) => s.events);
  const scrubSeq = useSessionState(sessionKey, (s) => s.scrubSeq);

  const markers = useMemo(() => events.filter(isMarkerlike), [events]);

  const domain = useMemo(() => {
    if (events.length === 0) return null;
    const first = events[0];
    const last = events[events.length - 1];
    if (!first || !last) return null;
    const start = Date.parse(first.ts);
    const end = Date.parse(last.ts);
    return end > start ? { start, end } : null;
  }, [events]);

  if (markers.length === 0) return null;

  return (
    <div className="relative h-6 shrink-0 border-b border-[var(--color-border-primary)] bg-[var(--color-bg-secondary)]">
      <div className="absolute inset-x-3 top-1/2 h-px -translate-y-1/2 bg-[var(--color-border-secondary)]" />
      {markers.map((evt) => {
        const pct = domain ? ((Date.parse(evt.ts) - domain.start) / (domain.end - domain.start)) * 100 : 0;
        const isActive = scrubSeq === evt.seq;
        return (
          <button
            key={`marker-${evt.seq}`}
            type="button"
            title={`${evt.event ?? "marker"} @ ${formatClock(evt.ts)}`}
            onClick={() => getSessionActions(sessionKey).setScrubSeq(evt.seq)}
            style={{ left: `calc(${Math.min(100, Math.max(0, pct))}% - 1px)` }}
            className={`absolute top-1/2 h-2.5 w-0.5 -translate-y-1/2 rounded-full ${
              isActive ? "bg-[var(--color-accent-primary)]" : "bg-[var(--color-text-tertiary)] hover:bg-[var(--color-accent-primary)]"
            }`}
          />
        );
      })}
    </div>
  );
}
