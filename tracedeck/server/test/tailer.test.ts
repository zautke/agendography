import { mkdtempSync, rmSync, writeFileSync, appendFileSync, openSync, ftruncateSync, closeSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileTailer } from "../src/tailer.js";

describe("FileTailer", () => {
  let dir: string;
  let filePath: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "tracedeck-tailer-"));
    filePath = path.join(dir, "events.jsonl");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // INC-2026-12-008: an unterminated line used to grow `pending` without bound
  // (Buffer.concat per chunk), so one oversized line held its whole length in
  // memory. A line past maxLineBytes is dropped and the read resumes at the
  // next newline.
  it("drops a line longer than maxLineBytes instead of buffering it without bound", () => {
    writeFileSync(filePath, `{"a":1}\n${"x".repeat(100_000)}\n{"a":2}\n`);
    const tailer = new FileTailer(filePath, 1024, 4096);
    const texts: string[] = [];
    for (let i = 0; i < 1000; i++) {
      const r = tailer.poll();
      texts.push(...r.lines.map((l) => l.text));
      if (!r.more) break;
    }
    expect(texts).toEqual(['{"a":1}', '{"a":2}']);
  });

  it("returns nothing for a file that does not exist yet", () => {
    const tailer = new FileTailer(filePath);
    const result = tailer.poll();
    expect(result.lines).toEqual([]);
    expect(result.rewritten).toBe(false);
  });

  it("reads complete lines appended since the last poll", () => {
    writeFileSync(filePath, '{"a":1}\n{"a":2}\n');
    const tailer = new FileTailer(filePath);
    const first = tailer.poll();
    expect(first.lines.map((l) => l.text)).toEqual(['{"a":1}', '{"a":2}']);

    appendFileSync(filePath, '{"a":3}\n');
    const second = tailer.poll();
    expect(second.lines.map((l) => l.text)).toEqual(['{"a":3}']);
  });

  it("buffers a trailing partial line and only emits it once terminated", () => {
    writeFileSync(filePath, '{"a":1}\n{"a":2}');
    const tailer = new FileTailer(filePath);
    const first = tailer.poll();
    // The partial second line is not yet terminated by \n — must not be emitted.
    expect(first.lines.map((l) => l.text)).toEqual(['{"a":1}']);

    appendFileSync(filePath, '}\n{"a":3}\n');
    const second = tailer.poll();
    expect(second.lines.map((l) => l.text)).toEqual(['{"a":2}}', '{"a":3}']);
  });

  it("detects a rewrite (truncation) and resets its cursor to 0", () => {
    writeFileSync(filePath, '{"a":1}\n{"a":2}\n{"a":3}\n');
    const tailer = new FileTailer(filePath);
    tailer.poll();

    // Simulate truncation in place (same inode on most filesystems, smaller size).
    const fd = openSync(filePath, "r+");
    ftruncateSync(fd, 0);
    closeSync(fd);
    writeFileSync(filePath, '{"b":1}\n');

    const result = tailer.poll();
    expect(result.rewritten).toBe(true);
    expect(result.lines.map((l) => l.text)).toEqual(['{"b":1}']);
  });

  it("does not flag the very first poll as a rewrite", () => {
    writeFileSync(filePath, '{"a":1}\n');
    const tailer = new FileTailer(filePath);
    const result = tailer.poll();
    expect(result.rewritten).toBe(false);
  });

  it("assigns increasing byte offsets across multiple lines and polls", () => {
    writeFileSync(filePath, "aaa\nbb\n");
    const tailer = new FileTailer(filePath);
    const first = tailer.poll();
    expect(first.lines[0]?.byteOffset).toBe(0);
    expect(first.lines[1]?.byteOffset).toBe(4); // "aaa\n" = 4 bytes

    appendFileSync(filePath, "c\n");
    const second = tailer.poll();
    expect(second.lines[0]?.byteOffset).toBe(7); // "aaa\nbb\n" = 7 bytes
  });

  it("reads a backlog larger than one chunk without decoding it as one string", () => {
    // A >512 MB backlog used to be decoded in one toString() and crash boot with
    // ERR_STRING_TOO_LONG; a tiny chunk size exercises the same boundary logic.
    writeFileSync(filePath, '{"a":1}\n{"b":"é"}\n{"c":3}\n');
    const tailer = new FileTailer(filePath, 3);
    const lines = [];
    let more = true;
    let polls = 0;
    while (more) {
      const r = tailer.poll();
      lines.push(...r.lines);
      more = r.more;
      polls++;
    }
    expect(polls).toBeGreaterThan(1); // peak memory is one chunk, not the file
    expect(lines.map((l) => l.text)).toEqual(['{"a":1}', '{"b":"é"}', '{"c":3}']);
    expect(lines.map((l) => l.byteOffset)).toEqual([0, 8, 19]);
  });

  it("keeps a multibyte character intact when a partial line spans polls", () => {
    const bytes = Buffer.from('{"b":"é"}\n');
    const split = bytes.indexOf(0xc3) + 1; // cut inside the 2-byte é
    writeFileSync(filePath, bytes.subarray(0, split));
    const tailer = new FileTailer(filePath);
    expect(tailer.poll().lines).toEqual([]);
    appendFileSync(filePath, bytes.subarray(split));
    expect(tailer.poll().lines.map((l) => l.text)).toEqual(['{"b":"é"}']);
  });
});
