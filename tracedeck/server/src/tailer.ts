// Per-file byte-offset tailer. Read-only downstream consumer: owns its own cursor
// in process memory, NEVER opens `.offsets.json`, NEVER writes to any sink file.
// See docs/blackboard/tracedeck/phase-2/architecture.md §3 item 5 (offset-ownership,
// binding) and sse-protocol.md §4.
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";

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
    /** Byte to start reading from: the end of a window already read by readTailLines. */
    startOffset = 0,
  ) {
    this.offset = startOffset;
  }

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

export interface TailWindow {
  /** Up to maxLines complete, non-empty lines, in file order. */
  lines: string[];
  /** Byte just past the last complete line: where a FileTailer resumes. An
   *  unterminated final line is left for that tailer. */
  end: number;
}

/** The last `maxLines` complete lines of a file, read backward from EOF one
 *  `chunkBytes` chunk per event-loop turn, so the cost is the window, not the
 *  file (a cold open of a 3.55 GB session drained the whole file and held the
 *  event loop for 140 s; tolerance sweep 2026-12-11). Missing file: no lines,
 *  end 0. A line longer than MAX_LINE_BYTES is dropped, as FileTailer does. */
export async function readTailLines(
  filePath: string,
  maxLines: number,
  chunkBytes = DEFAULT_CHUNK_BYTES,
  maxLineBytes = MAX_LINE_BYTES,
): Promise<TailWindow> {
  // Synchronous reads, one chunk per event-loop turn. Async fs calls queue on
  // libuv's 4-thread pool, which chokidar's stat polling keeps saturated on a
  // real sink (22,784 polled entries over the Docker Desktop bind mount): an
  // async tail read of a 125 MB session delivered nothing in 15 s there.
  let fd: number;
  try {
    fd = openSync(filePath, "r");
  } catch {
    return { lines: [], end: 0 };
  }
  try {
    const out: Buffer[] = []; // complete lines, newest first
    let pos = fstatSync(fd).size;
    let end = -1; // byte after the last "\n" in the file
    // Bytes from `pos` to the start of the newest line not yet emitted. Unless
    // `seek` is set it ends with that line's "\n" terminator.
    let carry: Buffer = Buffer.alloc(0);
    // True until a "\n" bounds the right edge: at EOF (an unterminated final
    // line is skipped) and after dropping an oversized line.
    let seek = true;
    let reads = 0;
    while (pos > 0 && out.length < maxLines) {
      const len = Math.min(chunkBytes, pos);
      pos -= len;
      if (reads++ > 0) await new Promise<void>((resolve) => setImmediate(resolve));
      const buf = Buffer.alloc(len);
      const bytesRead = readSync(fd, buf, 0, len, pos);
      let data = Buffer.concat([buf.subarray(0, bytesRead), carry]);
      if (seek) {
        const last = data.lastIndexOf(NEWLINE);
        if (last < 0) {
          carry = data.length > maxLineBytes ? Buffer.alloc(0) : data;
          continue;
        }
        if (end < 0) end = pos + last + 1;
        data = data.subarray(0, last + 1);
        seek = false;
      }
      // data ends with a "\n"; every line with a "\n" before it is complete.
      let stop = data.length - 1;
      while (stop > 0 && out.length < maxLines) {
        const nl = data.lastIndexOf(NEWLINE, stop - 1);
        if (nl < 0) break;
        if (stop - nl > 1) out.push(Buffer.from(data.subarray(nl + 1, stop)));
        stop = nl;
      }
      carry = Buffer.from(data.subarray(0, stop + 1));
      if (carry.length > maxLineBytes) {
        carry = Buffer.alloc(0); // oversized line: drop it, find the "\n" that precedes it
        seek = true;
      }
    }
    // Start of file: the bytes before the earliest "\n" are the first line.
    if (pos === 0 && !seek && out.length < maxLines && carry.length > 1) out.push(carry.subarray(0, carry.length - 1));
    return { lines: out.reverse().map((b) => b.toString("utf8")), end: Math.max(end, 0) };
  } finally {
    closeSync(fd);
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
