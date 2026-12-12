#!/usr/bin/env node
// TraceDeck tolerance probe: one SSE load against a running server, measured from outside.
// While the load runs it probes /healthz on a fixed cadence (the user-facing stall), samples
// container memory with `docker stats`, and reports one JSON line.
import { spawn } from "node:child_process";
import net from "node:net";
import { parseArgs } from "node:util";

function Usage() {
  return `Usage: tolerance.mjs -u|--url URL [-q|--query "session=tracecap:<id>"] [-c|--container NAME]
  [-m|--mode stream|stall|idle] [-i|--idle-ms 3000] [-t|--timeout-ms 900000] [-p|--probe-ms 100]
  [-d|--duration-ms 60000] [-l|--label TEXT] [-h|--help]
  stream: read the stream as fast as possible until every in-scope session's newest event
          has arrived (headsMissing 0), then --idle-ms without frames.
  stall:  open the stream and never read it (a stalled client) for --duration-ms.
  idle:   no client, probes and memory only, for --duration-ms (the control run).`;
}

const { values: a } = parseArgs({
  options: {
    url: { type: "string", short: "u" },
    query: { type: "string", short: "q", default: "" },
    container: { type: "string", short: "c" },
    mode: { type: "string", short: "m", default: "stream" },
    "idle-ms": { type: "string", short: "i", default: "3000" },
    "timeout-ms": { type: "string", short: "t", default: "900000" },
    "probe-ms": { type: "string", short: "p", default: "100" },
    "duration-ms": { type: "string", short: "d", default: "60000" },
    label: { type: "string", short: "l", default: "" },
    help: { type: "boolean", short: "h" },
  },
});
if (a.help || !a.url) {
  console.log(Usage());
  process.exit(a.help ? 0 : 2);
}
const idleMs = Number(a["idle-ms"]);
const timeoutMs = Number(a["timeout-ms"]);
const probeMs = Number(a["probe-ms"]);
const t0 = performance.now();
const now = () => performance.now() - t0;

// --- /healthz probes: one request every probeMs, overlapping, so a blocked loop shows as latency.
const probes = [];
let probing = true;
const probeTimer = setInterval(() => {
  const start = now();
  fetch(`${a.url}/healthz`, { signal: AbortSignal.timeout(300_000) })
    .then((r) => r.arrayBuffer())
    .then(() => {
      probes.push(now() - start);
    })
    .catch(() => probes.push(Infinity));
}, probeMs);

// --- container memory via docker stats, sequential samples.
const mem = [];
async function sampleMem() {
  while (probing && a.container) {
    const out = await new Promise((res) => {
      const p = spawn("docker", ["stats", "--no-stream", "--format", "{{.MemUsage}}", a.container]);
      let s = "";
      p.stdout.on("data", (d) => (s += d));
      p.on("close", () => res(s));
    });
    const m = /([\d.]+)\s*([KMG]i?B)/.exec(out);
    if (m) mem.push(Number(m[1]) * ({ KiB: 1 / 1024, KB: 1 / 1024, MiB: 1, MB: 1, GiB: 1024, GB: 1024 }[m[2]] ?? 1));
  }
}
const memDone = sampleMem();

const streamUrl = `${a.url}/api/stream${a.query ? `?${a.query}` : ""}`;
const r = { label: a.label, mode: a.mode, query: a.query, ttfbMs: null, firstEventMs: null, lastEventMs: null, events: 0, bytes: 0, headsMissing: null, timedOut: false };

/** The `id:` of each in-scope session's newest event, from the session list taken before
 *  connecting. Every backlog replay ends with it, so seeing all of them is the explicit
 *  completion signal: a quiet stream alone can be a hydrate still loading. */
async function expectedHeads() {
  const only = new URLSearchParams(a.query).get("session");
  const { sessions } = await (await fetch(`${a.url}/api/sessions`)).json();
  return new Set(
    sessions
      .filter((s) => s.lastSeq > 0 && (only === null || only === `${s.sink}:${s.sessionId}`))
      .map((s) => `${s.sink}:${s.sessionId}:${s.lastSeq}`),
  );
}

async function runStream() {
  const heads = await expectedHeads();
  const ctl = new AbortController();
  const res = await fetch(streamUrl, { signal: ctl.signal });
  r.ttfbMs = now();
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let lastFrame = now();
  const watchdog = setInterval(() => {
    // Done: every head has arrived, then no frames for idleMs (stream lines after the head).
    if (heads.size === 0 && now() - lastFrame >= idleMs) ctl.abort();
    if (now() > timeoutMs) {
      r.timedOut = true;
      ctl.abort();
    }
  }, 100);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      r.bytes += value.length;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) !== -1) {
        const frame = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (\S+)/m.exec(frame)?.[1];
        if (ev === "event" || ev === "marker") {
          heads.delete(/^id: (.+)$/m.exec(frame)?.[1]);
          r.events++;
          r.firstEventMs ??= now();
          r.lastEventMs = now();
          lastFrame = now();
        } else if (ev === "session-list" && r.events === 0) {
          lastFrame = now();
        }
      }
    }
  } catch {
    // aborted by the watchdog
  } finally {
    clearInterval(watchdog);
    r.headsMissing = heads.size;
  }
}

async function runStall() {
  const u = new URL(streamUrl);
  const sock = net.connect(Number(u.port || 80), u.hostname);
  sock.on("error", () => undefined);
  await new Promise((res) => sock.once("connect", res));
  sock.write(`GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.host}\r\nAccept: text/event-stream\r\n\r\n`);
  sock.pause(); // never read: the server-side socket fills, then its write path backs up
  r.ttfbMs = now();
  await new Promise((res) => setTimeout(res, Number(a["duration-ms"])));
  sock.destroy();
}

const runIdle = () => new Promise((res) => setTimeout(res, Number(a["duration-ms"])));
await ({ stall: runStall, idle: runIdle }[a.mode] ?? runStream)();
await new Promise((res) => setTimeout(res, 1000));
probing = false;
clearInterval(probeTimer);
await memDone;
const ok = probes.filter(Number.isFinite).sort((x, y) => x - y);
const q = (p) => (ok.length ? Math.round(ok[Math.min(ok.length - 1, Math.floor(p * ok.length))]) : null);
Object.assign(r, {
  backlogMs: r.lastEventMs === null ? null : Math.round(r.lastEventMs - (r.ttfbMs ?? 0)),
  mb: Math.round((r.bytes / 1048576) * 10) / 10,
  probes: probes.length,
  probeFailures: probes.length - ok.length,
  healthzP50Ms: q(0.5),
  healthzP99Ms: q(0.99),
  healthzMaxMs: ok.length ? Math.round(ok[ok.length - 1]) : null,
  stallsOver1s: ok.filter((x) => x > 1000).length,
  memStartMiB: mem.length ? Math.round(mem[0]) : null,
  memPeakMiB: mem.length ? Math.round(Math.max(...mem)) : null,
  memEndMiB: mem.length ? Math.round(mem[mem.length - 1]) : null,
});
for (const k of ["ttfbMs", "firstEventMs", "lastEventMs"]) if (r[k] !== null) r[k] = Math.round(r[k]);
console.log(JSON.stringify(r));
process.exit(0);
