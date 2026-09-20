import { createStore, type StoreApi } from "zustand/vanilla";
import type { DashEvent, TaskCard, ToolCallPair } from "../types/dashEvent";
import { durationMsOf, isErrorOf, lastAssistantMessageOf, toolInputOf, toolUseIdOf } from "../lib/raw";
import type { SessionKey } from "../lib/sessionKey";

export type FollowState = "live" | "paused" | "scrubbing";

export type Selection =
  | { kind: "event"; seq: number }
  | { kind: "toolcall"; toolUseId: string }
  | null;

const MAX_EVENTS = 6000;

export interface SessionState {
  sessionKey: SessionKey;
  ended: boolean;
  events: DashEvent[];
  toolPairs: Map<string, ToolCallPair>;
  taskCards: Map<string, TaskCard>;
  agentEvents: Map<string, DashEvent[]>;
  follow: FollowState;
  agentFollow: Map<string, FollowState>;
  newSinceCount: number;
  selected: Selection;
  scrubSeq: number | null;
  setFollow: (next: FollowState) => void;
  setAgentFollow: (agentId: string, next: FollowState) => void;
  jumpToLive: () => void;
  select: (sel: Selection) => void;
  setScrubSeq: (seq: number | null) => void;
  markEnded: () => void;
}

export type SessionStoreApi = StoreApi<SessionState>;

function ingestToolPair(evt: DashEvent, toolPairs: Map<string, ToolCallPair>): void {
  if (evt.kind !== "hook") return;
  const toolUseId = toolUseIdOf(evt.raw);
  if (!toolUseId) return;
  const existing = toolPairs.get(toolUseId);

  if (evt.event === "PreToolUse") {
    toolPairs.set(toolUseId, {
      toolUseId,
      toolName: evt.toolName ?? existing?.toolName ?? null,
      pre: evt,
      post: existing?.post ?? null,
      status: existing?.post ? existing.status : "running",
      durationMs: existing?.durationMs ?? null,
    });
  } else if (evt.event === "PostToolUse") {
    toolPairs.set(toolUseId, {
      toolUseId,
      toolName: evt.toolName ?? existing?.toolName ?? null,
      pre: existing?.pre ?? evt,
      post: evt,
      status: isErrorOf(evt.raw) ? "failed" : "success",
      durationMs: durationMsOf(evt.raw),
    });
  }
}

function ingestTaskCard(evt: DashEvent, taskCards: Map<string, TaskCard>): void {
  if (evt.kind === "hook" && evt.toolName === "Task") {
    const toolUseId = toolUseIdOf(evt.raw);
    if (!toolUseId) return;
    const existing = taskCards.get(toolUseId);

    if (evt.event === "PreToolUse") {
      const input = toolInputOf(evt.raw);
      const agentType = input && typeof input.subagent_type === "string" ? input.subagent_type : null;
      const description = input && typeof input.description === "string" ? input.description : null;
      taskCards.set(toolUseId, {
        toolUseId,
        agentId: existing?.agentId ?? null,
        agentType: existing?.agentType ?? agentType,
        description: existing?.description ?? description,
        status: "running",
        startedAt: existing?.startedAt ?? evt.ts,
        endedAt: null,
        lastAssistantMessage: existing?.lastAssistantMessage ?? null,
        depth: existing?.depth ?? evt.agent.depth + 1,
      });
    } else if (evt.event === "PostToolUse") {
      taskCards.set(toolUseId, {
        toolUseId,
        agentId: existing?.agentId ?? null,
        agentType: existing?.agentType ?? null,
        description: existing?.description ?? null,
        status: isErrorOf(evt.raw) ? "failed" : "success",
        startedAt: existing?.startedAt ?? evt.ts,
        endedAt: evt.ts,
        lastAssistantMessage: existing?.lastAssistantMessage ?? null,
        depth: existing?.depth ?? evt.agent.depth + 1,
      });
    }
    return;
  }

  // Stamp agentId onto the owning card the first time a child event names it.
  if (evt.agent.id && evt.agent.parentToolUseId) {
    const card = taskCards.get(evt.agent.parentToolUseId);
    if (card && !card.agentId) {
      taskCards.set(evt.agent.parentToolUseId, { ...card, agentId: evt.agent.id });
    }
  }

  // SubagentStop control markers carry a running last-assistant-message
  // one-liner (ux-plan.md (a)) — surface it on the owning card.
  if (evt.kind === "hook" && evt.event === "SubagentStop") {
    const toolUseId = toolUseIdOf(evt.raw) ?? evt.agent.parentToolUseId;
    const msg = lastAssistantMessageOf(evt.raw);
    if (toolUseId && msg) {
      const card = taskCards.get(toolUseId);
      if (card) taskCards.set(toolUseId, { ...card, lastAssistantMessage: msg });
    }
  }
}

export function createSessionStore(sessionKey: SessionKey): {
  store: SessionStoreApi;
  ingest: (batch: DashEvent[]) => void;
} {
  let pending: DashEvent[] = [];
  let flushScheduled = false;

  const store = createStore<SessionState>((set, get) => ({
    sessionKey,
    ended: false,
    events: [],
    toolPairs: new Map(),
    taskCards: new Map(),
    agentEvents: new Map(),
    follow: "live",
    agentFollow: new Map(),
    newSinceCount: 0,
    selected: null,
    scrubSeq: null,
    setFollow: (next) =>
      set({ follow: next, newSinceCount: next === "live" ? 0 : get().newSinceCount, scrubSeq: next === "scrubbing" ? get().scrubSeq : null }),
    setAgentFollow: (agentId, next) =>
      set((state) => {
        const agentFollow = new Map(state.agentFollow);
        agentFollow.set(agentId, next);
        return { agentFollow };
      }),
    jumpToLive: () => set({ follow: "live", newSinceCount: 0, scrubSeq: null }),
    select: (selected) => set({ selected }),
    setScrubSeq: (scrubSeq) => set({ scrubSeq, follow: scrubSeq === null ? get().follow : "scrubbing" }),
    markEnded: () => set({ ended: true }),
  }));

  function commit(batch: DashEvent[]): void {
    const state = store.getState();
    const events = state.events.slice();
    const toolPairs = new Map(state.toolPairs);
    const taskCards = new Map(state.taskCards);
    const agentEventsSrc = state.agentEvents;
    const touchedAgentLists = new Map<string, DashEvent[]>();

    function agentListFor(agentId: string): DashEvent[] {
      let list = touchedAgentLists.get(agentId);
      if (!list) {
        list = (agentEventsSrc.get(agentId) ?? []).slice();
        touchedAgentLists.set(agentId, list);
      }
      return list;
    }

    for (const evt of batch) {
      events.push(evt);
      if (evt.agent.depth > 0 && evt.agent.id) {
        agentListFor(evt.agent.id).push(evt);
      }
      ingestToolPair(evt, toolPairs);
      ingestTaskCard(evt, taskCards);
    }
    while (events.length > MAX_EVENTS) events.shift();

    const agentEvents = touchedAgentLists.size > 0 ? new Map(agentEventsSrc) : agentEventsSrc;
    for (const [agentId, list] of touchedAgentLists) {
      while (list.length > MAX_EVENTS) list.shift();
      agentEvents.set(agentId, list);
    }

    const wasLive = state.follow === "live";
    store.setState({
      events,
      toolPairs,
      taskCards,
      agentEvents,
      newSinceCount: wasLive ? 0 : state.newSinceCount + batch.length,
    });
  }

  function scheduleFlush(): void {
    if (flushScheduled) return;
    flushScheduled = true;
    requestAnimationFrame(() => {
      flushScheduled = false;
      if (pending.length === 0) return;
      const batch = pending;
      pending = [];
      commit(batch);
    });
  }

  function ingest(batch: DashEvent[]): void {
    if (batch.length === 0) return;
    pending.push(...batch);
    scheduleFlush();
  }

  return { store, ingest };
}
