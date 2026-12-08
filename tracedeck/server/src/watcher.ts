// Shallow chokidar watch on a sink root. depth:1 watches root/<sessionId> (dir
// add/remove) AND root/<sessionId>/<file> (file add/change) in one watcher —
// deliberately not a recursive deep-tree watch, which is a Windows dir-lock
// foot-gun for actively-written JSONL (architecture.md §1.1 "Server" note).
import chokidar, { type FSWatcher } from "chokidar";
import path from "node:path";
import type { Sink } from "./types.js";

export interface SinkWatcherHandlers {
  onSessionAdded: (sessionId: string) => void;
  onSessionRemoved: (sessionId: string) => void;
  onFileChanged: (sessionId: string, fileName: string) => void;
  onReady?: () => void;
}

/** Splits a path relative to `root` into [sessionId, fileName?] iff it is
 *  exactly one or two segments deep; returns null for anything deeper/shallower. */
function splitRelative(root: string, fullPath: string): [string, string | undefined] | null {
  const rel = path.relative(root, fullPath);
  if (!rel || rel.startsWith("..")) return null;
  const parts = rel.split(path.sep);
  if (parts.length === 1) return [parts[0] as string, undefined];
  if (parts.length === 2) return [parts[0] as string, parts[1]];
  return null;
}

export function watchSinkRoot(_sink: Sink, root: string, handlers: SinkWatcherHandlers): FSWatcher {
  // The sink roots are bind mounts of the daemon host's filesystem (9p/DrvFs
  // under WSL). Native inotify/ReadDirectoryChangesW events do not propagate
  // across that boundary, so a sink fed by a remote host (e.g. traces rsync'd
  // in from another machine) stays invisible until a restart. Polling is the
  // only mechanism that observes those writes.
  // ponytail: fixed 2s poll; make TRACEDECK_WATCH_INTERVAL_MS configurable if
  // sink size ever makes the stat sweep expensive.
  const watcher = chokidar.watch(root, {
    depth: 1,
    ignoreInitial: true,
    persistent: true,
    awaitWriteFinish: false,
    usePolling: true,
    interval: 2000,
    binaryInterval: 2000,
  });

  // A handler reads sink files; one it cannot read (EACCES, EIO over the bind
  // mount) must cost that event, not the process (INC-2026-12-008).
  const on = (event: "addDir" | "unlinkDir" | "add" | "change", fn: (p: string) => void): void => {
    watcher.on(event, (p: string) => {
      try {
        fn(p);
      } catch (err) {
        console.error(`[tracedeck] watcher ${event} handler failed for ${p}:`, err);
      }
    });
  };
  on("addDir", (dirPath) => {
    const split = splitRelative(root, dirPath);
    if (split && split[1] === undefined) handlers.onSessionAdded(split[0]);
  });
  on("unlinkDir", (dirPath) => {
    const split = splitRelative(root, dirPath);
    if (split && split[1] === undefined) handlers.onSessionRemoved(split[0]);
  });
  on("add", (filePath) => {
    const split = splitRelative(root, filePath);
    if (split && split[1] !== undefined) handlers.onFileChanged(split[0], split[1]);
  });
  on("change", (filePath) => {
    const split = splitRelative(root, filePath);
    if (split && split[1] !== undefined) handlers.onFileChanged(split[0], split[1]);
  });
  watcher.on("ready", () => handlers.onReady?.());

  return watcher;
}
