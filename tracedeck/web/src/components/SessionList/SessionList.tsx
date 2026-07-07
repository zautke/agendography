import { useEffect, useMemo, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { useSessionListState } from "../../stores/hooks";
import { getSessionStore } from "../../stores/registry";
import { sessionListStore } from "../../stores/sessionListStore";
import { makeSessionKey } from "../../lib/sessionKey";
import { fetchSessionSummaries } from "../../lib/sessionsApi";
import { USE_MOCK } from "../../lib/bootstrap";
import type { SessionSummary } from "../../types/dashEvent";
import { Badge } from "../shared/Badge";
import { StatusDot } from "../shared/StatusDot";
import { formatClock } from "../../lib/time";

const POLL_INTERVAL_MS = 4000;

function projectNameOf(cwd: string | null): string {
  if (!cwd) return "unknown";
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? cwd;
}

function agentCountOf(sink: SessionSummary["sink"], sessionId: string): number {
  const entry = getSessionStore(makeSessionKey(sink, sessionId));
  return entry ? entry.store.getState().agentEvents.size : 0;
}

export function SessionList() {
  // Select the stable Map reference itself, not a derived array — a fresh
  // array/object returned from a zustand selector on every call breaks
  // useSyncExternalStore's snapshot caching and causes an infinite render
  // loop. Derive the array with useMemo instead, keyed on the Map reference.
  const bySessionKey = useSessionListState((s) => s.bySessionKey);
  const navigate = useNavigate();

  // This page needs only session metadata (live badges, counts) — it must
  // not hold the full /api/stream firehose open just to show a list
  // (QG1 finding). Poll the REST companion instead; SessionPage owns the
  // scoped SSE connection for whichever one session is actually being
  // viewed (sessionStream.ts). Skipped in mock mode, where startMockStream
  // already owns sessionListStore and there is no real server to poll.
  useEffect(() => {
    if (USE_MOCK) return;
    let cancelled = false;
    let timer: number | undefined;

    function poll(): void {
      void fetchSessionSummaries()
        .then((sessions) => {
          if (cancelled) return;
          sessionListStore.getState().setSessions(1, sessions);
          sessionListStore.getState().setConnectionStatus("live");
        })
        .catch(() => {
          if (!cancelled) sessionListStore.getState().setConnectionStatus("error");
        })
        .finally(() => {
          if (!cancelled) timer = window.setTimeout(poll, POLL_INTERVAL_MS);
        });
    }

    poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  const sorted = useMemo(() => {
    return Array.from(bySessionKey.values()).sort((a, b) => {
      if (a.status === "live" && b.status !== "live") return -1;
      if (b.status === "live" && a.status !== "live") return 1;
      return b.lastSeq - a.lastSeq;
    });
  }, [bySessionKey]);

  if (sorted.length === 0) {
    return (
      <div className="mx-auto max-w-[var(--max-width-content)] px-6 py-16 text-center text-[var(--color-text-secondary)]">
        <p className="text-[var(--font-size-md)]">
          tracecap watches your Claude Code sessions automatically — start one to see it appear here.
        </p>
        <p className="mt-4 font-mono text-xs">
          tracecap sink: C:\Users\me\.claude\traces
          <br />
          legacy sink: C:\Users\me\.claude-traces
        </p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto">
      <table className="w-full border-collapse text-left text-[13px]">
        <thead className="sticky top-0 bg-[var(--color-bg-primary)] text-[var(--color-text-tertiary)]">
          <tr className="border-b border-[var(--color-border-primary)]">
            <Th />
            <Th>Project</Th>
            <Th>Sink</Th>
            <Th>Started</Th>
            <Th>Events</Th>
            <Th>Agents</Th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((s) => {
            const key = makeSessionKey(s.sink, s.sessionId);
            return (
              <tr
                key={key}
                onClick={() => {
                  void navigate(`/session/${encodeURIComponent(key)}`);
                }}
                className={`cursor-pointer border-b border-[var(--color-border-secondary)] hover:bg-[var(--color-bg-secondary)] ${
                  s.status === "live" ? "border-l-2 border-l-[var(--color-accent-primary)]" : "border-l-2 border-l-transparent"
                }`}
              >
                <td className="px-4 py-2.5">
                  <StatusDot status={s.status === "live" ? "running" : "skipped"} pulse={s.status === "live"} />
                </td>
                <td className="px-4 py-2.5 font-medium text-[var(--color-text-primary)]">{projectNameOf(s.cwd)}</td>
                <td className="px-4 py-2.5">
                  <Badge tone={s.sink === "tracecap" ? "accent" : "neutral"}>{s.sink}</Badge>
                </td>
                <td className="px-4 py-2.5 font-mono text-xs text-[var(--color-text-secondary)]">
                  {s.startedAt ? formatClock(s.startedAt) : "—"}
                </td>
                <td className="px-4 py-2.5 font-mono text-xs text-[var(--color-text-secondary)]">{s.lastSeq}</td>
                <td className="px-4 py-2.5 font-mono text-xs text-[var(--color-text-secondary)]">
                  {agentCountOf(s.sink, s.sessionId)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Th({ children }: { children?: ReactNode }) {
  return (
    <th className="px-4 py-2 text-[11px] font-medium uppercase tracking-[var(--letter-spacing-wide)]">{children}</th>
  );
}
