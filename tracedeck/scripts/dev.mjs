#!/usr/bin/env node
// Boots server (dev, watch) + web (Vite dev) concurrently. No dependency
// beyond Node's own child_process — see task-dag.md Lane_I / architecture.md §2.
import { spawn } from "node:child_process";

const procs = ["server", "web"].map((pkg) =>
  spawn("pnpm", ["--filter", pkg, "run", "dev"], { stdio: "inherit", shell: true }),
);

function shutdown() {
  for (const p of procs) p.kill();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
for (const p of procs) p.on("exit", (code) => code && shutdown());
