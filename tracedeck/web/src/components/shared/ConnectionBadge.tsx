import { useSessionListState } from "../../stores/hooks";

const LABEL: Record<string, string> = {
  connecting: "connecting…",
  live: "live server",
  mock: "mock data",
  error: "disconnected",
};

const DOT_CLASS: Record<string, string> = {
  connecting: "bg-[var(--color-data-waiting)]",
  live: "bg-[var(--color-data-success)]",
  mock: "bg-[var(--color-accent-secondary)]",
  error: "bg-[var(--color-data-failed)]",
};

export function ConnectionBadge() {
  const status = useSessionListState((s) => s.connectionStatus);
  return (
    <div className="flex items-center gap-2 font-mono text-xs text-[var(--color-text-secondary)]">
      <span className={`h-1.5 w-1.5 rounded-full ${DOT_CLASS[status]}`} aria-hidden />
      {LABEL[status]}
    </div>
  );
}
