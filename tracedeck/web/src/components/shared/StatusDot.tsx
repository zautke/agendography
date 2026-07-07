export type Status = "running" | "success" | "failed" | "skipped" | "waiting";

const STATUS_CLASS: Record<Status, string> = {
  running: "bg-[var(--color-data-running)]",
  success: "bg-[var(--color-data-success)]",
  failed: "bg-[var(--color-data-failed)]",
  skipped: "bg-[var(--color-data-skipped)]",
  waiting: "bg-[var(--color-data-waiting)]",
};

export function StatusDot({ status, pulse = false }: { status: Status; pulse?: boolean }) {
  return (
    <span
      className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_CLASS[status]} ${pulse ? "animate-pulse" : ""}`}
      aria-label={status}
      title={status}
    />
  );
}
