import path from "node:path";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Ports and proxy target come from apps/tracedeck/.env (SSoT) — see
// docs/blackboard/tracedeck/phase-2/env-ssot.md. No hardcoded duplicates.
// envDir is the app root (one level up from this package), not this
// package's own cwd, since the .env file is shared across web/server/grafana.
const ENV_DIR = path.resolve(process.cwd(), "..");

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ENV_DIR, "");
  const webPort = Number(env.TRACEDECK_WEB_PORT ?? 14551);
  const serverPort = Number(env.TRACEDECK_SERVER_PORT ?? 14550);
  const grafanaPort = env.GRAFANA_PORT ?? "12300";
  const grafanaMetricsUid = env.GRAFANA_DASH_METRICS_UID ?? "tracedeck-metrics";
  const grafanaTracesUid = env.GRAFANA_DASH_TRACES_UID ?? "tracedeck-traces";

  return {
    envDir: ENV_DIR,
    // Client code can't read unprefixed .env keys via import.meta.env at
    // runtime (Vite only auto-exposes VITE_-prefixed keys) — `define` maps
    // the existing SSoT keys onto VITE_-prefixed import.meta.env reads at
    // build time instead of duplicating literal values in source (SSoT rule).
    define: {
      "import.meta.env.VITE_GRAFANA_PORT": JSON.stringify(grafanaPort),
      "import.meta.env.VITE_GRAFANA_DASH_METRICS_UID": JSON.stringify(grafanaMetricsUid),
      "import.meta.env.VITE_GRAFANA_DASH_TRACES_UID": JSON.stringify(grafanaTracesUid),
    },
    plugins: [react(), tailwindcss()],
    server: {
      port: webPort,
      strictPort: true,
      proxy: {
        "/api": {
          target: `http://127.0.0.1:${serverPort}`,
          changeOrigin: true,
        },
      },
    },
    build: {
      target: "es2023",
    },
  };
});
