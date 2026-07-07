import type { ReactNode } from "react";

type Tone = "neutral" | "accent" | "thinking" | "tool";

const TONE_CLASS: Record<Tone, string> = {
  neutral: "border-[var(--color-border-primary)] text-[var(--color-text-secondary)]",
  accent: "border-[var(--color-accent-primary)]/50 text-[var(--color-accent-primary)]",
  thinking: "border-[var(--color-lane-thinking-border)] text-[#b8acf9]",
  tool: "border-[var(--color-lane-tool-border)] text-[var(--color-accent-primary)]",
};

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: Tone }) {
  return (
    <span
      className={`inline-flex items-center rounded-[var(--border-radius-sm)] border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-[var(--letter-spacing-wide)] ${TONE_CLASS[tone]}`}
    >
      {children}
    </span>
  );
}

export function DepthChip({ depth }: { depth: number }) {
  if (depth <= 0) return null;
  return <Badge tone="accent">D{depth}</Badge>;
}
