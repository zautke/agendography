// Config SSoT loader. Reads apps/tracedeck/.env (docs/blackboard/tracedeck/phase-2/env-ssot.md)
// via Node's built-in process.loadEnvFile — no dotenv dependency needed.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
// src/ -> server/ -> tracedeck/
const envPath = path.resolve(here, "..", "..", ".env");
if (existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var ${name} (checked ${envPath})`);
  return v;
}

export const env = {
  TRACEDECK_SERVER_HOST: process.env.TRACEDECK_SERVER_HOST ?? "127.0.0.1",
  TRACEDECK_SERVER_PORT: Number(process.env.TRACEDECK_SERVER_PORT ?? "14550"),
  TRACE_DIR: required("TRACE_DIR"),
  TRACE_ROOT: required("TRACE_ROOT"),
  WEB_ROOT: process.env.WEB_ROOT,
};
