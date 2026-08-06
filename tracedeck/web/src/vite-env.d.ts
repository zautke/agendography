/// <reference types="vite/client" />

// Grafana port/UIDs and the mock-mode flag are build-time constants injected
// via vite.config.ts's `define`, sourced from apps/tracedeck/.env (SSoT) —
// see docs/blackboard/tracedeck/phase-2/env-ssot.md.
interface ImportMetaEnv {
  readonly VITE_GRAFANA_PORT: string;
  readonly VITE_GRAFANA_DASH_METRICS_UID: string;
  readonly VITE_GRAFANA_DASH_TRACES_UID: string;
  readonly VITE_GRAFANA_DASH_AST_INDEXER_UID: string;
  readonly VITE_USE_MOCK?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
