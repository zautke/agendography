import { useMemo, useState } from "react";
import { JsonView, darkStyles } from "react-json-view-lite";
import "react-json-view-lite/dist/index.css";
import type { SessionKey } from "../../lib/sessionKey";
import { useSessionState } from "../../stores/hooks";
import { readObject, toolInputOf } from "../../lib/raw";
import { Badge } from "../shared/Badge";

type Tab = "payload" | "raw" | "subagent";

/** Fixed right-side panel, one instance per session, selection-drives-detail
 *  (ux-plan.md (c)). Not a modal — stays mounted so focus order is stable.
 *  Tabs shown only when applicable to the selected row's kind. */
export function Inspector({
  sessionKey,
  onOpenTask,
}: {
  sessionKey: SessionKey;
  onOpenTask: (toolUseId: string) => void;
}) {
  const selected = useSessionState(sessionKey, (s) => s.selected);
  const events = useSessionState(sessionKey, (s) => s.events);
  const agentEvents = useSessionState(sessionKey, (s) => s.agentEvents);
  const pair = useSessionState(sessionKey, (s) => (selected?.kind === "toolcall" ? s.toolPairs.get(selected.toolUseId) : undefined));

  const event = useMemo(() => {
    if (selected?.kind !== "event") return undefined;
    const found = events.find((e) => e.seq === selected.seq);
    if (found) return found;
    for (const list of agentEvents.values()) {
      const f = list.find((e) => e.seq === selected.seq);
      if (f) return f;
    }
    return undefined;
  }, [selected, events, agentEvents]);

  const availableTabs: Tab[] = useMemo(() => {
    if (pair) return pair.toolName === "Task" ? ["payload", "raw", "subagent"] : ["payload", "raw"];
    if (event) return ["raw"];
    return [];
  }, [pair, event]);

  const [requestedTab, setRequestedTab] = useState<Tab>("payload");
  const tab: Tab | null = availableTabs.includes(requestedTab) ? requestedTab : (availableTabs[0] ?? null);

  if (!selected || (!pair && !event)) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-center text-[13px] text-[var(--color-text-tertiary)]">
        Select a row to inspect it.
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 gap-1 border-b border-[var(--color-border-primary)] px-3 pt-2">
        {availableTabs.map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setRequestedTab(t)}
            className={`rounded-t-[var(--border-radius-sm)] px-2.5 py-1.5 text-[12px] font-medium uppercase tracking-[var(--letter-spacing-wide)] ${
              tab === t
                ? "border-b-2 border-b-[var(--color-accent-primary)] text-[var(--color-text-primary)]"
                : "text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]"
            }`}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3">
        {tab === "payload" && pair && <PayloadTab toolInput={toolInputOf(pair.pre.raw)} toolResponse={readObject(pair.post?.raw)?.tool_response ?? null} />}
        {tab === "raw" && <RawTab raw={pair ? { pre: pair.pre.raw, post: pair.post?.raw ?? null } : event?.raw} />}
        {tab === "subagent" && pair && (
          <div className="p-2">
            <button
              type="button"
              onClick={() => onOpenTask(pair.toolUseId)}
              className="rounded-[var(--border-radius-md)] border border-[var(--color-accent-primary)]/50 px-3 py-1.5 text-[13px] text-[var(--color-accent-primary)] hover:bg-[var(--color-bg-tertiary)]"
            >
              Open subagent lane
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function PayloadTab({ toolInput, toolResponse }: { toolInput: Record<string, unknown> | null; toolResponse: unknown }) {
  return (
    <div className="flex flex-col gap-4">
      <section>
        <Badge tone="neutral">tool_input</Badge>
        <div className="mt-1.5 text-[12px]">
          {toolInput ? <JsonView data={toolInput} style={darkStyles} /> : <EmptyValue />}
        </div>
      </section>
      <section>
        <Badge tone="neutral">tool_response</Badge>
        <div className="mt-1.5 text-[12px]">
          {toolResponse && typeof toolResponse === "object" ? (
            <JsonView data={toolResponse as Record<string, unknown>} style={darkStyles} />
          ) : (
            <EmptyValue />
          )}
        </div>
      </section>
    </div>
  );
}

function RawTab({ raw }: { raw: unknown }) {
  const text = useMemo(() => JSON.stringify(raw, null, 2) ?? "null", [raw]);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => void navigator.clipboard.writeText(text)}
        className="absolute right-0 top-0 rounded-[var(--border-radius-sm)] border border-[var(--color-border-primary)] px-2 py-1 text-[11px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
      >
        Copy
      </button>
      <pre className="mt-8 whitespace-pre-wrap break-all font-mono text-[11px] leading-[var(--line-height-normal)] text-[var(--color-text-secondary)]">
        {text}
      </pre>
    </div>
  );
}

function EmptyValue() {
  return <span className="font-mono text-[11px] text-[var(--color-text-tertiary)]">—</span>;
}
