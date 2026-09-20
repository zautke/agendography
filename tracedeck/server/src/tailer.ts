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
}

/**
 * Tails one file from its own remembered byte offset. Handles the trailing
 * partial-line case (writer flushed mid-line) by buffering the incomplete
 * tail and re-prepending it on the next poll, so a line is only ever
 * returned once it is `\n`-terminated.
 */
export class FileTailer {
  private offset = 0;
  private buffer = "";
  private lastIno: number | bigint | null = null;

  constructor(private readonly filePath: string) {}

  poll(): TailResult {
    let size: number;
    let ino: number | bigint;
    try {
      const stat = statSync(this.filePath);
      size = stat.size;
      ino = stat.ino;
    } catch {
      // File does not exist yet (e.g. control.jsonl before the first hook fires).
      return { lines: [], rewritten: false };
    }

    let rewritten = false;
    if (this.lastIno !== null && (ino !== this.lastIno || size < this.offset)) {
      rewritten = true;
      this.offset = 0;
      this.buffer = "";
    }
    this.lastIno = ino;

    if (size <= this.offset) {
      return { lines: [], rewritten };
    }

    const toRead = size - this.offset;
    const chunk = Buffer.alloc(toRead);
    const fd = openSync(this.filePath, "r");
    try {
      readSync(fd, chunk, 0, toRead, this.offset);
    } finally {
      closeSync(fd);
    }

    const startByteOffset = this.offset - Buffer.byteLength(this.buffer, "utf8");
    const text = this.buffer + chunk.toString("utf8");
    const parts = text.split("\n");

    const lines: TailLine[] = [];
    let consumed = 0;
    for (let i = 0; i < parts.length - 1; i++) {
      const line = parts[i] ?? "";
      if (line.length > 0) {
        lines.push({ text: line, byteOffset: startByteOffset + consumed });
      }
      consumed += Buffer.byteLength(line, "utf8") + 1; // +1 for the \n
    }
    this.buffer = parts[parts.length - 1] ?? "";
    this.offset += toRead;

    return { lines, rewritten };
  }

  /** Current read cursor, for diagnostics/tests only — never persisted. */
  get cursor(): number {
    return this.offset;
  }
}
