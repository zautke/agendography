import { useStore } from "zustand";
import { getOrCreateSessionStore } from "./registry";
import { sessionListStore, type SessionListState } from "./sessionListStore";
import type { SessionState } from "./sessionStore";
import type { SessionKey } from "../lib/sessionKey";

export function useSessionState<T>(sessionKey: SessionKey, selector: (state: SessionState) => T): T {
  const { store } = getOrCreateSessionStore(sessionKey);
  return useStore(store, selector);
}

/** Imperative action access — actions are stable references for the life of
 *  the store, so calling them does not need a subscription. Never read
 *  state through this path; use useSessionState with a narrow selector. */
export function getSessionActions(sessionKey: SessionKey): SessionState {
  return getOrCreateSessionStore(sessionKey).store.getState();
}

export function useSessionListState<T>(selector: (state: SessionListState) => T): T {
  return useStore(sessionListStore, selector);
}
