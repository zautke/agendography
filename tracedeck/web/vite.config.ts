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

  return {
    envDir: ENV_DIR,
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
