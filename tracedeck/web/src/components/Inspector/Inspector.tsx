import { useEffect, useMemo, useState } from "react";
import { JsonView, darkStyles } from "react-json-view-lite";
import "react-json-view-lite/dist/index.css";
import { parseSessionKey, type SessionKey } from "../../lib/sessionKey";
import { useSessionState } from "../../stores/hooks";
import { readObject, toolInputOf } from "../../lib/raw";
import { artifactUrl, formatBytes, previewKindOf, type ArtifactEntry } from "../../lib/artifacts";
import { useSessionArtifacts } from "../../lib/useSessionArtifacts";
import { Badge } from "../shared/Badge";

type Tab = "payload" | "raw" | "artifacts" | "subagent";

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
  const sessionArtifacts = useSessionArtifacts(sessionKey);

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

  const hasArtifacts = sessionArtifacts.artifacts.length > 0;

  const availableTabs: Tab[] = useMemo(() => {
    const tabs: Tab[] = pair ? ["payload", "raw"] : event ? ["raw"] : [];
    if (tabs.length === 0) return tabs;
    if (hasArtifacts) tabs.push("artifacts");
    if (pair?.toolName === "Task") tabs.push("subagent");
    return tabs;
  }, [pair, event, hasArtifacts]);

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
        {tab === "artifacts" && <ArtifactsTab sessionKey={sessionKey} artifacts={sessionArtifacts.artifacts} />}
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

const PREVIEW_TEXT_LIMIT = 20_000;

/** ux-plan.md (c).3 — ArtifactsBrowser, lives inside Inspector rather than
 *  as a standalone route. Lists every artifact captured for the session
 *  (filename + size); clicking one fetches and previews it (image inline,
 *  text inline, else a download link) via the existing
 *  GET /api/sessions/:id/artifacts/* endpoint. */
function ArtifactsTab({ sessionKey, artifacts }: { sessionKey: SessionKey; artifacts: ArtifactEntry[] }) {
  const { sink, sessionId } = parseSessionKey(sessionKey);
  const [openPath, setOpenPath] = useState<string | null>(null);
  const selectedEntry = artifacts.find((a) => a.relPath === openPath) ?? null;

  if (artifacts.length === 0) {
    return <div className="p-2 text-[13px] text-[var(--color-text-tertiary)]">No artifacts captured for this session.</div>;
  }

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-1">
        {artifacts.map((a) => (
          <li key={a.relPath}>
            <button
              type="button"
              onClick={() => setOpenPath(a.relPath === openPath ? null : a.relPath)}
              className={`flex w-full items-center justify-between gap-2 rounded-[var(--border-radius-sm)] px-2 py-1.5 text-left text-[12px] ${
                openPath === a.relPath
                  ? "bg-[var(--color-bg-tertiary)] text-[var(--color-text-primary)]"
                  : "text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-tertiary)]"
              }`}
            >
              <span className="truncate font-mono">{a.relPath}</span>
              <span className="shrink-0 font-mono text-[11px] text-[var(--color-text-tertiary)]">{formatBytes(a.bytes)}</span>
            </button>
          </li>
        ))}
      </ul>
      {selectedEntry && <ArtifactPreview sink={sink} sessionId={sessionId} entry={selectedEntry} />}
    </div>
  );
}

function ArtifactPreview({ sink, sessionId, entry }: { sink: string; sessionId: string; entry: ArtifactEntry }) {
  const kind = previewKindOf(entry.relPath);
  const url = useMemo(() => artifactUrl(sink, sessionId, entry.relPath), [sink, sessionId, entry.relPath]);
  // Keyed by the url the result belongs to, so "loading" is derived by
  // comparing urls during render rather than a setState call at the top of
  // the effect body.
  const [textResult, setTextResult] = useState<{ url: string; status: "ready" | "error"; body: string } | null>(null);

  useEffect(() => {
    if (kind !== "text") return;
    let cancelled = false;
    fetch(url)
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(String(res.status)))))
      .then((body) => {
        if (!cancelled) setTextResult({ url, status: "ready", body });
      })
      .catch(() => {
        if (!cancelled) setTextResult({ url, status: "error", body: "" });
      });
    return () => {
      cancelled = true;
    };
  }, [url, kind]);

  const textLoading = kind === "text" && textResult?.url !== url;

  return (
    <div className="rounded-[var(--border-radius-md)] border border-[var(--color-border-primary)] p-2">
      <div className="mb-2 flex items-center justify-between gap-2">
        <Badge tone="neutral">{entry.kind ?? "artifact"}</Badge>
        <a href={url} download className="text-[11px] text-[var(--color-accent-primary)] hover:underline">
          Download
        </a>
      </div>
      {kind === "image" && <img src={url} alt={entry.relPath} className="max-w-full rounded-[var(--border-radius-sm)]" />}
      {kind === "text" && textLoading && <EmptyValue />}
      {kind === "text" && !textLoading && textResult?.status === "error" && (
        <span className="text-[12px] text-[var(--color-data-failed)]">Failed to load preview.</span>
      )}
      {kind === "text" && !textLoading && textResult?.status === "ready" && (
        <pre className="max-h-[320px] overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-[var(--line-height-normal)] text-[var(--color-text-secondary)]">
          {textResult.body.length > PREVIEW_TEXT_LIMIT
            ? `${textResult.body.slice(0, PREVIEW_TEXT_LIMIT)}\n… truncated, use Download for full content`
            : textResult.body}
        </pre>
      )}
      {kind === "binary" && <span className="text-[12px] text-[var(--color-text-tertiary)]">No inline preview — use Download.</span>}
    </div>
  );
}

function EmptyValue() {
  return <span className="font-mono text-[11px] text-[var(--color-text-tertiary)]">—</span>;
}
