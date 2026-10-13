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
/** Bytes read per syscall. Keeps every decode far below V8's ~512 MB string cap. */
const DEFAULT_CHUNK_BYTES = 8 * 1024 * 1024;
const NEWLINE = 0x0a;

export class FileTailer {
  private offset = 0;
  /** Undecoded bytes of the trailing partial line, so a multibyte character
   *  split across reads is decoded whole once its line is complete. */
  private pending: Buffer = Buffer.alloc(0);
  private lastIno: number | bigint | null = null;

  constructor(
    private readonly filePath: string,
    private readonly chunkBytes = DEFAULT_CHUNK_BYTES,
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
      if (nl > 0) lines.push({ text: data.toString("utf8", 0, nl), byteOffset: lineStart });
      lineStart += nl + 1;
      data = data.subarray(nl + 1);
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
