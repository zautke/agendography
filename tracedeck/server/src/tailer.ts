// Per-file byte-offset tailer. Read-only downstream consumer: owns its own cursor
// in process memory, NEVER opens `.offsets.json`, NEVER writes to any sink file.
// See docs/blackboard/tracedeck/phase-2/architecture.md §3 item 5 (offset-ownership,
// binding) and sse-protocol.md §4.
import { closeSync, openSync, readSync, statSync } from "node:fs";

export interface TailLine {
  /** Complete line text (no trailing \n), UTF-8 decoded. */
  text: string;
  /** Byte offset of this line's first byte within the file, for provenance only. */
  byteOffset: number;
}

export interface TailResult {
  lines: TailLine[];
  /** True the poll in which a truncation/inode-change (log rotation, session
   *  restart reusing a path) was detected. Cursor and partial-line buffer are
   *  reset to 0 before this poll's read. */
  rewritten: boolean;
  /** True when unread bytes remain after this poll (backlog larger than one chunk). */
  more: boolean;
}

/**
 * Tails one file from its own remembered byte offset. Handles the trailing
 * partial-line case (writer flushed mid-line) by buffering the incomplete
 * tail and re-prepending it on the next poll, so a line is only ever
 * returned once it is `\n`-terminated.
 *
 * One poll reads at most `chunkBytes`, so peak memory is one chunk's lines
 * however large the backlog; callers loop while `more` is true.
 */
/** Bytes read per syscall. Each read crosses the Docker Desktop host/VM file
 *  share, and an 8 MB read failed with ENOMEM under host memory pressure
 *  (INC-2026-12-008); 1 MB keeps the per-read allocation small. */
const DEFAULT_CHUNK_BYTES = 1024 * 1024;
/** Longest line buffered whole. Real sink lines peak near 0.4 MB; a longer
 *  unterminated run is dropped rather than held in memory without bound. */
export const MAX_LINE_BYTES = 32 * 1024 * 1024;
const NEWLINE = 0x0a;

export class FileTailer {
  private offset = 0;
  /** Undecoded bytes of the trailing partial line, so a multibyte character
   *  split across reads is decoded whole once its line is complete. */
  private pending: Buffer = Buffer.alloc(0);
  private lastIno: number | bigint | null = null;
  /** True while skipping the rest of a line that exceeded maxLineBytes. */
  private discarding = false;

  constructor(
    private readonly filePath: string,
    private readonly chunkBytes = DEFAULT_CHUNK_BYTES,
    private readonly maxLineBytes = MAX_LINE_BYTES,
  ) {}

  poll(): TailResult {
    let size: number;
    let ino: number | bigint;
    try {
      const stat = statSync(this.filePath);
      size = stat.size;
      ino = stat.ino;
    } catch {
      // File does not exist yet (e.g. control.jsonl before the first hook fires).
      return { lines: [], rewritten: false, more: false };
    }

    let rewritten = false;
    if (this.lastIno !== null && (ino !== this.lastIno || size < this.offset)) {
      rewritten = true;
      this.offset = 0;
      this.pending = Buffer.alloc(0);
      this.discarding = false;
    }
    this.lastIno = ino;

    const lines: TailLine[] = [];
    if (size <= this.offset) {
      return { lines, rewritten, more: false };
    }

    const chunk = Buffer.alloc(Math.min(this.chunkBytes, size - this.offset));
    const fd = openSync(this.filePath, "r");
    let n: number;
    try {
      n = readSync(fd, chunk, 0, chunk.length, this.offset);
    } finally {
      closeSync(fd);
    }
    let lineStart = this.offset - this.pending.length;
    let data = Buffer.concat([this.pending, chunk.subarray(0, n)]);
    let nl: number;
    while ((nl = data.indexOf(NEWLINE)) !== -1) {
      if (this.discarding) this.discarding = false; // end of an oversized line
      else if (nl > 0) lines.push({ text: data.toString("utf8", 0, nl), byteOffset: lineStart });
      lineStart += nl + 1;
      data = data.subarray(nl + 1);
    }
    if (this.discarding || data.length > this.maxLineBytes) {
      if (!this.discarding) {
        console.warn(`[tracedeck] tailer: dropping a line over ${this.maxLineBytes} bytes at byte ${lineStart} of ${this.filePath}`);
      }
      this.discarding = true;
      data = data.subarray(data.length);
    }
    this.pending = Buffer.from(data);
    this.offset += n;

    // A zero-byte read below the stat'd size (truncated after stat, or a bind
    // mount reporting a stale size) must end the caller's drain loop, or it
    // spins forever with the event loop blocked.
    return { lines, rewritten, more: n > 0 && this.offset < size };
  }

  /** Current read cursor, for diagnostics/tests only — never persisted. */
  get cursor(): number {
    return this.offset;
  }
}

/** Complete lines from the first ("head") or last ("tail") bytes of a file,
 *  without reading the rest. The window starts at `bytes` and widens x4, up to
 *  `maxBytes`, until it holds a complete line. Lines cut by a window edge, and
 *  an unterminated final line, are dropped. Missing file: []. */
export function readEdgeLines(
  filePath: string,
  edge: "head" | "tail",
  bytes = 64 * 1024,
  maxBytes = MAX_LINE_BYTES,
): string[] {
  let size: number;
  try {
    size = statSync(filePath).size;
  } catch {
    return [];
  }
  if (size === 0) return [];
  const fd = openSync(filePath, "r");
  try {
    for (let want = Math.min(bytes, size); ; want = Math.min(want * 4, size, maxBytes)) {
      const start = edge === "head" ? 0 : size - want;
      const buf = Buffer.alloc(want);
      const n = readSync(fd, buf, 0, want, start);
      const parts = buf.toString("utf8", 0, n).split("\n");
      if (edge === "tail" && start > 0) parts.shift();
      parts.pop();
      const lines = parts.filter((p) => p.length > 0);
      if (lines.length > 0 || want >= size || want >= maxBytes) return lines;
    }
  } finally {
    closeSync(fd);
  }
}
