import { createSessionStore, type SessionStoreApi } from "./sessionStore";
import type { SessionKey } from "../lib/sessionKey";
import type { DashEvent } from "../types/dashEvent";

interface RegistryEntry {
  store: SessionStoreApi;
  ingest: (batch: DashEvent[]) => void;
}

const registry = new Map<SessionKey, RegistryEntry>();

export function getOrCreateSessionStore(sessionKey: SessionKey): RegistryEntry {
  let entry = registry.get(sessionKey);
  if (!entry) {
    const { store, ingest } = createSessionStore(sessionKey);
    entry = { store, ingest };
    registry.set(sessionKey, entry);
  }
  return entry;
}

export function getSessionStore(sessionKey: SessionKey): RegistryEntry | undefined {
  return registry.get(sessionKey);
}

export function listKnownSessionKeys(): SessionKey[] {
  return Array.from(registry.keys());
}
