import { createStore } from "zustand/vanilla";
import type { SessionSummary } from "../types/dashEvent";
import { makeSessionKey, type SessionKey } from "../lib/sessionKey";

export interface SessionListState {
  protocolV: number | null;
  bySessionKey: Map<SessionKey, SessionSummary>;
  connectionStatus: "connecting" | "live" | "mock" | "error";
  setSessions: (protocolV: number, sessions: SessionSummary[]) => void;
  setConnectionStatus: (status: SessionListState["connectionStatus"]) => void;
}

export const sessionListStore = createStore<SessionListState>((set, get) => ({
  protocolV: null,
  bySessionKey: new Map(),
  connectionStatus: "connecting",
  setSessions: (protocolV, sessions) => {
    const bySessionKey = new Map(get().bySessionKey);
    for (const s of sessions) {
      bySessionKey.set(makeSessionKey(s.sink, s.sessionId), s);
    }
    set({ protocolV, bySessionKey });
  },
  setConnectionStatus: (connectionStatus) => set({ connectionStatus }),
}));
