// INC-2026-12-008 live probe: once the boot scan finished and the watchers
// started, a legacy sink file the container user could not open (EACCES)
// threw inside a chokidar handler and killed the process. A handler failure
// must be logged and the watcher must keep running.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchSinkRoot } from "../src/watcher.js";

describe("watchSinkRoot", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "tracedeck-watch-"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it("logs a throwing handler instead of crashing, and keeps delivering events", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const files: string[] = [];
    let ready!: () => void;
    const isReady = new Promise<void>((r) => (ready = r));
    const watcher = watchSinkRoot("legacy", root, {
      onSessionAdded: () => undefined,
      onSessionRemoved: () => undefined,
      onFileChanged: (_id, file) => {
        files.push(file);
        throw Object.assign(new Error("EACCES: permission denied, open"), { code: "EACCES" });
      },
      onReady: () => ready(),
    });
    try {
      await isReady;
      mkdirSync(path.join(root, "s1"));
      writeFileSync(path.join(root, "s1", "events.jsonl"), "{}\n");
      writeFileSync(path.join(root, "s1", "control.jsonl"), "{}\n");
      for (let i = 0; i < 100 && files.length < 2; i++) await new Promise((r) => setTimeout(r, 100));
      expect(files.sort()).toEqual(["control.jsonl", "events.jsonl"]);
      expect(errors).toHaveBeenCalled();
    } finally {
      await watcher.close();
    }
  });
});
