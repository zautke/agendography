import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import { formatDateClock, relativeTime } from "../../lib/time";

const POLL_INTERVAL_MS = 4000;
const RELATIVE_TICK_MS = 30_000;
const NOISE_SEQ_THRESHOLD = 5; // hide one-shot `-p` runs when noise filter on

function projectNameOf(cwd: string | null): string {
  if (!cwd) return "unknown";
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? cwd;
}

function agentCountOf(sink: SessionSummary["sink"], sessionId: string): number {
  const entry = getSessionStore(makeSessionKey(sink, sessionId));
  return entry ? entry.store.getState().agentEvents.size : 0;
}

// ---------------------------------------------------------------------------
// Filter / view state (persisted to localStorage as one blob)

type ViewMode = "linear" | "grouped";
type GroupSort = "recent" | "alpha";
type SortCol = "default" | "startedAt" | "lastTs" | "lastSeq";

interface Filters {
  sink: "all" | "tracecap" | "legacy";
  liveOnly: boolean;
  agentKind: string | null; // null = all
  started: "all" | "today" | "7d";
  lastActive: "all" | "1h" | "24h";
  hideNoise: boolean;
  search: string;
}

const DEFAULT_FILTERS: Filters = {
  sink: "all",
  liveOnly: false,
  agentKind: null,
  started: "all",
  lastActive: "all",
  hideNoise: false,
  search: "",
};

interface ViewPrefs {
  mode: ViewMode;
  groupSort: GroupSort;
  sortCol: SortCol;
  sortDesc: boolean;
  filters: Filters;
  collapsed: string[];
}

const PREFS_KEY = "tracedeck.sessionList.prefs.v1";

function loadPrefs(): ViewPrefs {
  const fallback: ViewPrefs = {
    mode: "linear",
    groupSort: "recent",
    sortCol: "default",
    sortDesc: true,
    filters: DEFAULT_FILTERS,
    collapsed: [],
  };
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<ViewPrefs>;
    return {
      ...fallback,
      ...parsed,
      filters: { ...DEFAULT_FILTERS, ...(parsed.filters ?? {}), search: "" },
    };
  } catch {
    return fallback;
  }
}

function filterMatch(s: SessionSummary, f: Filters, now: number): boolean {
  if (f.sink !== "all" && s.sink !== f.sink) return false;
  if (f.liveOnly && s.status !== "live") return false;
  if (f.agentKind !== null && (s.agentKind ?? "unknown") !== f.agentKind) return false;
  if (f.hideNoise && s.lastSeq < NOISE_SEQ_THRESHOLD) return false;
  if (f.started !== "all") {
    if (!s.startedAt) return false;
    const t = new Date(s.startedAt).getTime();
    if (f.started === "today") {
      const midnight = new Date(now).setHours(0, 0, 0, 0);
      if (t < midnight) return false;
    } else if (now - t > 7 * 86_400_000) return false;
  }
  if (f.lastActive !== "all") {
    if (!s.lastTs) return false;
    const t = new Date(s.lastTs).getTime();
    const win = f.lastActive === "1h" ? 3_600_000 : 86_400_000;
    if (now - t > win) return false;
  }
  if (f.search) {
    const q = f.search.toLowerCase();
    if (!projectNameOf(s.cwd).toLowerCase().includes(q) && !s.sessionId.toLowerCase().includes(q)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------

export function SessionList() {
  // Select the stable Map reference itself, not a derived array — a fresh
  // array/object returned from a zustand selector on every call breaks
  // useSyncExternalStore's snapshot caching and causes an infinite render
  // loop. Derive the array with useMemo instead, keyed on the Map reference.
  const bySessionKey = useSessionListState((s) => s.bySessionKey);
  const navigate = useNavigate();

  const [initial] = useState(loadPrefs);
  const [mode, setMode] = useState<ViewMode>(initial.mode);
  const [groupSort, setGroupSort] = useState<GroupSort>(initial.groupSort);
  const [sortCol, setSortCol] = useState<SortCol>(initial.sortCol);
  const [sortDesc, setSortDesc] = useState(initial.sortDesc);
  const [filters, setFilters] = useState<Filters>(initial.filters);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set(initial.collapsed));
  const [now, setNow] = useState(() => Date.now());
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const prefs: ViewPrefs = {
      mode,
      groupSort,
      sortCol,
      sortDesc,
      filters: { ...filters, search: "" },
      collapsed: [...collapsed],
    };
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      /* private mode etc. — prefs just don't persist */
    }
  }, [mode, groupSort, sortCol, sortDesc, filters, collapsed]);

  // relative-time tick
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), RELATIVE_TICK_MS);
    return () => window.clearInterval(t);
  }, []);

  // `/` focuses search
  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (e.key === "/" && document.activeElement?.tagName !== "INPUT") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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

  const all = useMemo(() => Array.from(bySessionKey.values()), [bySessionKey]);

  const agentKinds = useMemo(() => {
    const kinds = new Set<string>();
    for (const s of all) kinds.add(s.agentKind ?? "unknown");
    return [...kinds].sort();
  }, [all]);

  const filtered = useMemo(() => all.filter((s) => filterMatch(s, filters, now)), [all, filters, now]);

  const sorted = useMemo(() => {
    const dir = sortDesc ? 1 : -1;
    const ts = (v: string | null) => (v ? new Date(v).getTime() : 0);
    return [...filtered].sort((a, b) => {
      if (a.status === "live" && b.status !== "live") return -1;
      if (b.status === "live" && a.status !== "live") return 1;
      switch (sortCol) {
        case "startedAt":
          return dir * (ts(b.startedAt) - ts(a.startedAt));
        case "lastTs":
          return dir * (ts(b.lastTs) - ts(a.lastTs));
        case "lastSeq":
          return dir * (b.lastSeq - a.lastSeq);
        default:
          return b.lastSeq - a.lastSeq;
      }
    });
  }, [filtered, sortCol, sortDesc]);

  interface Group {
    name: string;
    sessions: SessionSummary[];
    live: number;
    events: number;
    latest: string | null;
  }

  const groups = useMemo<Group[]>(() => {
    if (mode !== "grouped") return [];
    const byName = new Map<string, Group>();
    for (const s of sorted) {
      const name = projectNameOf(s.cwd);
      let g = byName.get(name);
      if (!g) {
        g = { name, sessions: [], live: 0, events: 0, latest: null };
        byName.set(name, g);
      }
      g.sessions.push(s);
      if (s.status === "live") g.live += 1;
      g.events += s.lastSeq;
      if (s.lastTs && (!g.latest || s.lastTs > g.latest)) g.latest = s.lastTs;
    }
    const list = [...byName.values()];
    if (groupSort === "alpha") list.sort((a, b) => a.name.localeCompare(b.name));
    else
      list.sort((a, b) => {
        if (a.live !== b.live) return b.live - a.live;
        return (b.latest ?? "").localeCompare(a.latest ?? "");
      });
    return list;
  }, [sorted, mode, groupSort]);

  const hiddenCount = all.length - filtered.length;
  const filtersActive = hiddenCount > 0 || filters.search !== "";

  function toggleCollapse(name: string): void {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  function sortBy(col: SortCol): void {
    if (sortCol === col) setSortDesc((d) => !d);
    else {
      setSortCol(col);
      setSortDesc(true);
    }
  }

  const sortArrow = (col: SortCol) => (sortCol === col ? (sortDesc ? " ↓" : " ↑") : "");

  function renderRow(s: SessionSummary, indent = false): ReactNode {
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
        <td className={`px-4 py-2.5 font-medium text-[var(--color-text-primary)] ${indent ? "pl-8" : ""}`}>
          {projectNameOf(s.cwd)}
        </td>
        <td className="px-4 py-2.5">
          <Badge tone={s.sink === "tracecap" ? "accent" : "neutral"}>{s.sink}</Badge>
        </td>
        <td className="px-4 py-2.5 font-mono text-xs text-[var(--color-text-secondary)]">
          {formatDateClock(s.startedAt)}
        </td>
        <td
          className="px-4 py-2.5 font-mono text-xs text-[var(--color-text-secondary)]"
          title={formatDateClock(s.lastTs)}
        >
          {relativeTime(s.lastTs, now)}
        </td>
        <td className="px-4 py-2.5 font-mono text-xs text-[var(--color-text-secondary)]">{s.lastSeq}</td>
        <td className="px-4 py-2.5 font-mono text-xs text-[var(--color-text-secondary)]">
          {agentCountOf(s.sink, s.sessionId)}
        </td>
      </tr>
    );
  }

  if (all.length === 0) {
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
    <div className="flex h-full flex-col">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--color-border-primary)] bg-[var(--color-bg-primary)] px-4 py-2">
        <ModeToggle<ViewMode> value={mode} options={["linear", "grouped"]} onChange={setMode} />
        {mode === "grouped" && (
          <ModeToggle<GroupSort> value={groupSort} options={["recent", "alpha"]} onChange={setGroupSort} />
        )}
        <span className="h-4 w-px bg-[var(--color-border-primary)]" />
        <FilterCycle
          label="sink"
          value={filters.sink}
          options={["all", "tracecap", "legacy"]}
          onChange={(sink) => setFilters((f) => ({ ...f, sink }))}
        />
        <FilterButton
          active={filters.liveOnly}
          title="Show live sessions only"
          onClick={() => setFilters((f) => ({ ...f, liveOnly: !f.liveOnly }))}
        >
          live
        </FilterButton>
        {agentKinds.length > 1 && (
          <FilterCycle
            label="agent"
            value={filters.agentKind ?? "all"}
            options={["all", ...agentKinds]}
            onChange={(v) => setFilters((f) => ({ ...f, agentKind: v === "all" ? null : v }))}
          />
        )}
        <FilterCycle
          label="started"
          value={filters.started}
          options={["all", "today", "7d"]}
          onChange={(started) => setFilters((f) => ({ ...f, started }))}
        />
        <FilterCycle
          label="active"
          value={filters.lastActive}
          options={["all", "1h", "24h"]}
          onChange={(lastActive) => setFilters((f) => ({ ...f, lastActive }))}
        />
        <FilterButton
          active={filters.hideNoise}
          title={`Hide sessions with fewer than ${NOISE_SEQ_THRESHOLD} events`}
          onClick={() => setFilters((f) => ({ ...f, hideNoise: !f.hideNoise }))}
        >
          no-noise
        </FilterButton>
        <input
          ref={searchRef}
          type="search"
          placeholder="search  ( / )"
          value={filters.search}
          onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
          className="w-44 rounded-[var(--border-radius-sm)] border border-[var(--color-border-primary)] bg-[var(--color-bg-secondary)] px-2 py-1 text-xs text-[var(--color-text-primary)] placeholder:text-[var(--color-text-tertiary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent-primary)]"
        />
        {filtersActive && (
          <span className="flex items-center gap-2 text-[11px] text-[var(--color-text-tertiary)]">
            hiding {hiddenCount}
            <button
              type="button"
              onClick={() => setFilters(DEFAULT_FILTERS)}
              className="text-[var(--color-accent-primary)] hover:underline"
            >
              clear
            </button>
          </span>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-left text-[13px]">
          <thead className="sticky top-0 bg-[var(--color-bg-primary)] text-[var(--color-text-tertiary)]">
            <tr className="border-b border-[var(--color-border-primary)]">
              <Th />
              <Th>Project</Th>
              <Th>Sink</Th>
              <Th onClick={() => sortBy("startedAt")}>Started{sortArrow("startedAt")}</Th>
              <Th onClick={() => sortBy("lastTs")}>Last{sortArrow("lastTs")}</Th>
              <Th onClick={() => sortBy("lastSeq")}>Events{sortArrow("lastSeq")}</Th>
              <Th>Agents</Th>
            </tr>
          </thead>
          {sorted.length === 0 ? (
            <tbody>
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-[var(--color-text-tertiary)]">
                  no sessions match filters
                </td>
              </tr>
            </tbody>
          ) : mode === "linear" ? (
            <tbody>{sorted.map((s) => renderRow(s))}</tbody>
          ) : (
            groups.map((g) => (
              <tbody key={g.name}>
                <tr
                  onClick={() => toggleCollapse(g.name)}
                  className="cursor-pointer border-b border-[var(--color-border-primary)] bg-[var(--color-bg-secondary)] hover:bg-[var(--color-bg-tertiary)]"
                >
                  <td className="px-4 py-2 text-[var(--color-text-tertiary)]">
                    {collapsed.has(g.name) ? "▸" : "▾"}
                  </td>
                  <td className="px-4 py-2 font-medium text-[var(--color-text-primary)]" colSpan={2}>
                    {g.name}
                    <span className="ml-3 text-[11px] font-normal text-[var(--color-text-tertiary)]">
                      {g.sessions.length} session{g.sessions.length === 1 ? "" : "s"}
                      {g.live > 0 && <span className="text-[var(--color-accent-primary)]"> · {g.live} live</span>}
                    </span>
                  </td>
                  <td className="px-4 py-2" />
                  <td className="px-4 py-2 font-mono text-xs text-[var(--color-text-tertiary)]" title={formatDateClock(g.latest)}>
                    {relativeTime(g.latest, now)}
                  </td>
                  <td className="px-4 py-2 font-mono text-xs text-[var(--color-text-tertiary)]">{g.events}</td>
                  <td className="px-4 py-2" />
                </tr>
                {!collapsed.has(g.name) && g.sessions.map((s) => renderRow(s, true))}
              </tbody>
            ))
          )}
        </table>
      </div>
    </div>
  );
}

function Th({ children, onClick }: { children?: ReactNode; onClick?: () => void }) {
  return (
    <th
      onClick={onClick}
      className={`px-4 py-2 text-[11px] font-medium uppercase tracking-[var(--letter-spacing-wide)] ${
        onClick ? "cursor-pointer select-none hover:text-[var(--color-text-secondary)]" : ""
      }`}
    >
      {children}
    </th>
  );
}

/** Segmented text toggle — active bright, inactive muted (Inspector tab convention). */
function ModeToggle<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
}) {
  return (
    <span className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-[var(--letter-spacing-wide)]">
      {options.map((opt, i) => (
        <span key={opt} className="flex items-center gap-1">
          {i > 0 && <span className="text-[var(--color-text-tertiary)]">|</span>}
          <button
            type="button"
            onClick={() => onChange(opt)}
            className={
              opt === value
                ? "text-[var(--color-text-primary)]"
                : "text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]"
            }
          >
            {opt}
          </button>
        </span>
      ))}
    </span>
  );
}

function FilterButton({
  active,
  title,
  onClick,
  children,
}: {
  active: boolean;
  title: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={`rounded-[var(--border-radius-sm)] px-2 py-0.5 text-[11px] font-medium uppercase tracking-[var(--letter-spacing-wide)] ${
        active
          ? "bg-[var(--color-bg-tertiary)] text-[var(--color-accent-primary)]"
          : "text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]"
      }`}
    >
      {children}
    </button>
  );
}

/** Cycles through options on click; shows `label: value`. */
function FilterCycle<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
}) {
  const next = options[(options.indexOf(value) + 1) % options.length] as T;
  return (
    <FilterButton active={value !== options[0]} title={`Filter by ${label} (next: ${next})`} onClick={() => onChange(next)}>
      {label}: {value}
    </FilterButton>
  );
}
