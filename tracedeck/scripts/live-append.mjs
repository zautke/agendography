#!/usr/bin/env node
// Replays real tracecap lines into a new live session at a fixed rate, for TraceDeck load tests.
// Each line keeps its payload; seq and session_id are rewritten so the target is one coherent session.
import { appendFileSync, createReadStream, mkdirSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { parseArgs } from "node:util";

function Usage() {
  return `Usage: live-append.mjs -s|--source FILE -d|--dest SESSION_DIR [-r|--rate 50] [-n|--count 0] [-h|--help]
  Appends lines from --source to --dest/events.jsonl at --rate lines/s (--count 0 = until the source ends).`;
}

const { values: a } = parseArgs({
  options: {
    source: { type: "string", short: "s" },
    dest: { type: "string", short: "d" },
    rate: { type: "string", short: "r", default: "50" },
    count: { type: "string", short: "n", default: "0" },
    help: { type: "boolean", short: "h" },
  },
});
if (a.help || !a.source || !a.dest) {
  console.log(Usage());
  process.exit(a.help ? 0 : 2);
}
mkdirSync(a.dest, { recursive: true });
const out = path.join(a.dest, "events.jsonl");
const sessionId = path.basename(a.dest);
const gapMs = 1000 / Number(a.rate);
const max = Number(a.count);
let seq = 0;
let bytes = 0;
const t0 = Date.now();
for await (const line of readline.createInterface({ input: createReadStream(a.source), crlfDelay: Infinity })) {
  if (!line) continue;
  const rec = JSON.parse(line);
  rec.seq = ++seq;
  rec.session_id = sessionId;
  const text = `${JSON.stringify(rec)}\n`;
  appendFileSync(out, text);
  bytes += text.length;
  if (max && seq >= max) break;
  const due = t0 + seq * gapMs - Date.now();
  if (due > 0) await new Promise((r) => setTimeout(r, due));
}
console.log(JSON.stringify({ lines: seq, mb: Math.round((bytes / 1048576) * 10) / 10, seconds: Math.round((Date.now() - t0) / 1000) }));
