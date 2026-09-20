import { useMemo } from "react";
import type { DashEvent } from "../../types/dashEvent";
import type { SessionKey } from "../../lib/sessionKey";
import { getSessionActions, useSessionState } from "../../stores/hooks";

const BUCKET_COUNT = 56;

interface Bucket {
  count: number;
  seq: number | null;
}

/** Events/s activity sparkline across the whole session (main + every
 *  subagent), drives scrub on click (ux-plan.md (b)/(e)). Hand-rolled bars
 *  rather than uPlot for V1 — same click-to-scrub contract, smaller surface;
 *  see phase-3/web-notes.md for the tradeoff. */
export function ActivityStrip({ sessionKey }: { sessionKey: SessionKey }) {
  const events = useSessionState(sessionKey, (s) => s.events);
  const agentEvents = useSessionState(sessionKey, (s) => s.agentEvents);
  const scrubSeq = useSessionState(sessionKey, (s) => s.scrubSeq);

  const sorted = useMemo(() => {
    const combined: DashEvent[] = [...events];
    for (const list of agentEvents.values()) combined.push(...list);
    combined.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
    return combined;
  }, [events, agentEvents]);

  const buckets = useMemo<Bucket[]>(() => {
    const empty = Array.from({ length: BUCKET_COUNT }, (): Bucket => ({ count: 0, seq: null }));
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    if (!first || !last) return empty;
    const start = Date.parse(first.ts);
    const end = Date.parse(last.ts);
    const span = end - start;
    for (const evt of sorted) {
      const t = Date.parse(evt.ts);
      const idx = span > 0 ? Math.min(BUCKET_COUNT - 1, Math.floor(((t - start) / span) * BUCKET_COUNT)) : 0;
      const bucket = empty[idx];
      if (!bucket) continue;
      bucket.count += 1;
      if (bucket.seq === null) bucket.seq = evt.seq;
    }
    return empty;
  }, [sorted]);

  const maxCount = Math.max(1, ...buckets.map((b) => b.count));
  const activeIdx = useMemo(() => {
    if (scrubSeq === null) return -1;
    return buckets.findIndex((b) => b.seq === scrubSeq);
  }, [buckets, scrubSeq]);

  return (
    <div className="flex h-10 shrink-0 items-end gap-px border-b border-[var(--color-border-primary)] bg-[var(--color-bg-secondary)] px-3 py-1.5">
      {buckets.map((bucket, i) => (
        <button
          key={i}
          type="button"
          disabled={bucket.seq === null}
          title={bucket.seq !== null ? `${bucket.count} events` : undefined}
          onClick={() => {
            if (bucket.seq !== null) getSessionActions(sessionKey).setScrubSeq(bucket.seq);
          }}
          style={{ height: `${Math.max(8, (bucket.count / maxCount) * 100)}%` }}
          className={`min-w-[2px] flex-1 rounded-t-[1px] ${
            i === activeIdx
              ? "bg-[var(--color-accent-primary)]"
              : bucket.count > 0
                ? "bg-[var(--color-accent-secondary)] hover:bg-[var(--color-accent-primary)]"
                : "bg-[var(--color-border-secondary)]"
          }`}
        />
      ))}
    </div>
  );
}
