# Runbook — OTel content-capture cutover (collector + CLI gates)

Status: **DRAFT, not executed.** Written 2026-12-11. Every command below is for the operator; nothing here has been run against the live stack except the read-only inspections cited under "Facts discovered".
Claims tagged **UNVERIFIED** were not proven when this was written. Prove each one in the rehearsal (§7) or in Phase 0 before relying on it.

## 1. Scope, directive, roles, preconditions

### 1.1 What is cut over

| Change | Where | Effect |
|---|---|---|
| zautke/agentography#7 (`feat/otel-content-capture-on`) | `tracedeck/otel/collector.yaml`, `collector.langfuse.yaml`, `tracecap/agy/agy_otel_hook.py` | Removes `transform/strip_opencode_prompts`, so OpenCode `ai.prompt*` reaches Tempo. The agy hook exports `lastUserInput`, tool args and the transcript row. |
| zautke/dot-agents#79 (`feat/otel-content-capture-on`) | `settings/global/claude-settings.json`, `codex-config.toml`, `bin/agent-otel.{sh,ps1}`, `env-contract.toml` | Claude Code `OTEL_LOG_*` = 1, raw bodies to `file:${AGENT_OTEL_RAW_BODIES_DIR}`, content cap 1 MiB. Codex `log_user_prompt` / `log_agent_responses` / `log_guardian_assessments` = true and `tool_result.max_bytes` = 1 MiB. Copilot CLI `SPAN_AND_EVENT` + message content. |

### 1.2 Owner directive (verbatim, 2026-12-11)

> "we need a formal cut over procedure. After guarantee that everything's flushed from the current memory queue."

Earlier the same day:

> "yes, ALL cli content gates need to flipped to on"

### 1.3 Roles

| Role | Who | Owns |
|---|---|---|
| Owner | repo owner | Go/no-go at G0 and G3; accepts any residual-loss figure. |
| Operator | one human or agent at a plain bash terminal on largo | Runs every command and keeps the evidence directory. **The operator's shell must not emit OTLP.** Use a plain terminal, not an instrumented Claude/Codex/Copilot session (§3.2). |
| Reviewer | second agent or human | Before G3, re-reads the raw evidence files (not the operator's summary) and signs the acceptance table (§6.1). |

### 1.4 Preconditions (all must hold before Phase 0)

1. **Review bots.** Both PRs have had their review bots post, and every finding is addressed or declined with a one-line reply naming the rule. As of 2026-12-11 23:20Z both are draft, with 0 reviews and 0 comments (`gh pr view`).
2. **Versions and changelog** (org rule: merge into `development` = MINOR bump plus a `CHANGELOG.md` entry in the same commit):
   - agentography 0.7.0 → **0.8.0**
   - dot-agents 0.12.0 → **0.13.0** (`VERSION`)
   - Each repo's `CHANGELOG.md` gets the entry in the bump commit.
3. **Raw-bodies disk headroom.** `AGENT_OTEL_RAW_BODIES_DIR` is set on each host by environment variable, in the first env-chain file (`~/.agents/local/.env`), on a volume that has **at least 20 GiB free and is at most 85 % used** at cutover time.
   - **largo:** never the internal SSD. The contract default `${USER_DIR}/.agentography/otel-raw-bodies` (`env-contract.toml`, PR #79) resolves to `/Users/<user>/…`, which is the internal SSD, so on largo **the default is forbidden and the override is mandatory.**
   - Measured 2026-12-11 (`df -h`):
     - internal SSD (`/System/Volumes/Data`): 16 GiB free, 91 % used. **Disqualified.**
     - `/Volumes/FLOUNDER`: 28 GiB free, 71 % used. Qualifies.
     - `/Volumes/DEV`: 41 GiB free, 89 % used. Fails the 85 % rule.
   - The owner picks the volume. Example line in `~/.agents/local/.env`: `AGENT_OTEL_RAW_BODIES_DIR=/Volumes/FLOUNDER/otel-raw-bodies`
   - **adagio:** `C:` had 238 GiB free (`Get-PSDrive C`), so the default `~/.agentography/otel-raw-bodies` qualifies. Setting it explicitly is still recommended.
   - Create the directory before cutover (`mkdir -p`). Whether Claude Code creates it itself is **UNVERIFIED**.
4. **Pruning plan exists before raw bodies are enabled.** This is a scheduled job per host, installed and dry-run once:
   - largo: a launchd agent running `find "$AGENT_OTEL_RAW_BODIES_DIR" -type f -mtime +7 -delete` daily, plus a size guard that deletes oldest-first when the directory exceeds 10 GiB.
   - adagio: a Scheduled Task running `Get-ChildItem $env:AGENT_OTEL_RAW_BODIES_DIR -File -Recurse | ? LastWriteTime -lt (Get-Date).AddDays(-7) | Remove-Item`.
   - The retention values (7 days / 10 GiB) are proposals for the owner to confirm. Without an installed pruner, **stop: do not enable raw bodies.**
5. **Downstream healthy.** `tracedeck-otel-lgtm` is `healthy` (`docker --context adagio-ssh ps`). The LGTM-internal collector's queues are 0 (§3.3 step c4).
6. **Rehearsal (§7) passed** within the last 24 h, and its evidence is saved.

### 1.5 Facts discovered (read-only, 2026-12-11 ~23:15Z)

- **Compose project and files:**
  - project `tracedeck`, files `C:\Users\me\dev\agentography\tracedeck\compose.yml` + `.env`
  - adagio checkout on `development` @ `29f9c6c`, clean
  - compose 5.6.0, Docker 29.8.2
- **Service `otel-gateway`, container `tracedeck-otel-gateway`:**
  - image `otel/opentelemetry-collector-contrib:0.151.0`, network `tracedeck_default`, `restart: unless-stopped`
  - ports `0.0.0.0:14317->4317` (gRPC), `14318->4318` (HTTP), `14319->4319` (HTTPS)
  - config is a **bind mount of a single file**: `C:\Users\me\dev\agentography\tracedeck\otel\collector.yaml` → `/etc/otelcol-contrib/config.yaml:ro`
- **No `stop_grace_period`** is set, and `Config.StopTimeout` is `<nil>`. A plain `docker stop` / `compose stop` / `compose up` recreate therefore waits **10 s, then SIGKILL**.
- **No `service.telemetry` section.** At v0.151.0 the default internal metrics are a Prometheus pull reader on **`localhost:8888`** (`service/telemetry/otelconftelemetry/factory.go`; feature gate `telemetry.UseLocalHostAsDefaultMetricsAddress`, Beta since v0.111.0, so on by default). Two consequences:
  - Port 8888 is neither published nor reachable from other containers.
  - The image is distroless, so there is no shell for `docker exec curl`.
  - Whether :8888 is actually serving is **UNVERIFIED**: the startup log lines have rotated away (json-file, `max-size 10m`, `max-file 3`).
- **The gateway's internal metrics are NOT in the LGTM Prometheus.** The `otelcol_*` series there have `instance=a1bf0d11-…`, exporters `otlp_http/logs|traces|metrics`. That is the collector **inside** `grafana/otel-lgtm`, not the gateway (whose `service.instance.id` is `b4b8d00f-e378-4a33-9060-01f9409659f2` in its debug log). Do not use those series as gateway evidence.
- **Traffic.** In the 10 minutes before 23:15Z the debug exporter printed 190 trace batches (≈19/min) from Claude Code, OpenCode and Codex. **After cutover the debug exporter (`verbosity: normal`) prints span attributes, so full prompt content will also land in the Docker json log**, which rotates at 3 × 10 MB. Capture shutdown evidence immediately, before rotation.
- **Grafana datasource proxy works anonymously.** Use `http://adagio.local:4350/api/datasources/proxy/uid/{tempo,loki,prometheus}/…`. Loki `service_name` values seen: `claude-code`, `codex-app-server`, `codex_cli_rs`.
- **dot-agents delivery** (`scripts/bootstrap-symlinks.sh`):
  - Claude: `~/.claude/settings.json` is a **regenerated copy**, not a link. `merge-claude-settings.py` resolves `${VAR}` from the env contract **at merge time**, so the raw-bodies path is frozen into the file. Changing the variable later requires re-running the merge.
  - **Codex: `~/.codex/config.toml` is `seed_file`d. If it already exists, bootstrap logs `KEEP` and does not overwrite it.** The Codex gate flip therefore **does not reach live Codex through relink**; it must be applied by hand on each host (§5.2).
  - Copilot: `bin/agent-otel.{sh,ps1}` run straight from the `~/.agents` checkout, so a `git pull` there changes every new Copilot launch.

## 2. Ordering rationale

```mermaid
flowchart TD
  P[Preconditions 1.4 + rehearsal 7] --> M[Merge both PRs into development<br/>no host pulls yet]
  M --> Q[Quiesce all emitters on largo + adagio<br/>end every CLI session]
  Q --> F[FLUSH GUARANTEE 3: prove gateway queues empty]
  F --> S[Graceful stop, timeout 120 s; capture shutdown log]
  S --> D[Pull agentography on adagio; start gateway on new config]
  D --> H[Health: synthetic OTLP probes reach Tempo + Loki<br/>opencode-named probe keeps ai.prompt]
  H --> C[Client cutover per host: pull dot-agents, merge Claude settings,<br/>hand-apply Codex otel keys, set raw-bodies dir]
  C --> R[Restart CLI sessions; per-CLI content verification]
  R --> A[Acceptance 6 + release records]
```

Why this order:

1. **Merging changes nothing live.** Hosts only change on `git pull` and relink, so merging both PRs first is safe and gives one known commit to deploy.
2. **Quiesce before touching the collector.** The gateway has no persistent queue. The only loss that survives a clean drain is data emitted while the receivers are down (§3.6). With zero emitters, that loss is zero by construction, and the quiet period is measurable.
3. **Collector before clients.** Only OpenCode content depends on the collector. Claude, Codex and Copilot content passes the current config unchanged, because the transform only matches `^opencode`. Even so, flipping the collector first means every session restarted with content gates on talks to the final pipeline, and no OpenCode prompt is emitted into a pipeline that still strips it.
4. **Clients last, sessions restarted.** Running CLI processes keep their start-time environment and config. New gates apply only to new processes, and the sessions had to end for quiescence anyway.
5. **One window.** Quiesce, collector, clients and restart happen in a single maintenance window, so sessions end only once.

## 3. FLUSH GUARANTEE

Goal: prove, with metrics and logs, that every item the gateway accepted was exported before the old process exited, and measure (not assume) anything lost while it was down.

### 3.1 How the collector shuts down at v0.151.0 (from source, tag `v0.151.0`)

| Step | Behaviour | Source |
|---|---|---|
| Signal | SIGTERM/SIGINT end the control loop. SIGHUP reloads the config: `service.Shutdown`, then rebuild, in the same process. | `otelcol/collector.go` L366-399 |
| Deadline | `shutdown(ctx)` uses the run context, which has **no deadline**. The only bound is Docker's stop timeout, then SIGKILL. | `otelcol/collector.go` L401-420 |
| Logs | `"Starting shutdown..."`, then pipelines, then extensions, then `"Shutdown complete."`. Startup logs `"Everything is ready. Begin running and processing data."` | `service/service.go` L264, L278, L292 |
| Order | `ShutdownAll` in topological order: receivers stop first, then processors, then exporters, "so that each component has a chance to drain to its consumer". | `service/internal/graph/graph.go` L450-460 |
| `batch` | `Shutdown` closes `shutdownC`. Each shard sends its remaining items, and Shutdown waits for the goroutines. **The batch is flushed.** | `processor/batchprocessor/batch_processor.go` L175-215 |
| Exporter | `BaseExporter.Shutdown`: "First shutdown the retry sender, so the queue sender can flush the queue without retries", then the queue sender, then the exporter. | `exporter/exporterhelper/internal/base_exporter.go` L138-153 |
| Memory queue | `Shutdown` marks the queue stopped. `Read` keeps returning items until it is empty. `asyncQueue.Shutdown` waits for all consumers (`stopWG.Wait()`). **The queue is drained.** | `exporter/exporterhelper/internal/queue/memory_queue.go` L137-181, `async_queue.go` L70-74 |
| Retry during drain | A retry in back-off returns `experr.NewShutdownErr` when the retry sender stops. Each drained item gets **one attempt, no retry**. A failed attempt is logged `"Exporting failed. Dropping data."` with `dropped_items`. | `retry_sender.go` L65-145, `queue_sender.go` L50 |
| Defaults (otlp_http/lgtm) | `timeout` 30 s per attempt; queue: requests sizer, `queue_size` 1000, `num_consumers` 10, `block_on_overflow` false; `retry_on_failure` initial 5 s, max interval 30 s, **`max_elapsed_time` 5 min**. | `exporter/otlphttpexporter/factory.go` L44-53; `exporter/exporterhelper/internal/queue_sender.go` L25-37; `config/configretry/backoff.go` L14-23 |

Consequences:

- A healthy idle gateway drains in well under 1 s.
- The drain only becomes slow or lossy when (i) items are still queued and (ii) `otel-lgtm` is slow or failing. In that case each in-flight or drained request can take up to 30 s and is then dropped, not retried.
- `max_elapsed_time` does **not** extend shutdown. It only governs how long an item can sit in retry while the gateway is running, which is why §3.3 waits out retries **before** the stop.

### 3.2 Metrics access (no config change)

The gateway's metrics listen on `localhost:8888` inside its network namespace. A throwaway curl container that **joins that namespace** can read them. This changes nothing in the gateway: no restart, no config edit, no bind mount, so it is legal through the ssh context.

```bash
# largo, plain bash terminal (NOT an instrumented agent session)
EV=~/cutover-evidence/$(date -u +%Y%m%dT%H%M%SZ); mkdir -p "$EV"; echo "$EV"
gwm() { docker --context adagio-ssh run --rm --network container:tracedeck-otel-gateway curlimages/curl:8.11.1 -fsS http://localhost:8888/metrics; }
gwsum() {  # one line per series that matters; names are regex-tolerant of the _total suffix
  grep -E '^otelcol_(receiver_(accepted|refused|failed)_(spans|log_records|metric_points)|exporter_(sent|send_failed|enqueue_failed)_(spans|log_records|metric_points)|exporter_queue_(size|capacity))(_total)?\{' ; }
gwm | tee "$EV/metrics-probe.txt" | gwsum
```

- **UNVERIFIED:** that `curlimages/curl:8.11.1` exists. Pin whatever tag the rehearsal used.
- **UNVERIFIED:** that :8888 serves.
- **UNVERIFIED:** the exact series names and the `_total` suffix. The defaults set `WithoutTypeSuffix: true` and `WithoutUnits: true`, so counters are expected **without** `_total` on this endpoint, but the regex accepts both.
- Metric names are documented at v0.151.0 in `exporter/exporterhelper/documentation.md`, `receiver/receiverhelper/documentation.md` and `processor/batchprocessor/documentation.md`.
- The batch processor exposes **no pending-items gauge**. Its emptiness is proven by the accepted == sent reconciliation below.

**If `gwm` returns nothing (connection refused): this is §3.7 (f).** Proof by metrics is impossible with the current config. Follow §3.7.

### 3.3 Procedure

All `docker` calls go from largo through `--context adagio-ssh`. Any `compose up/create` runs **on adagio** in PowerShell (`ssh adagio`), because bind-mount paths must resolve on adagio. Never `docker compose down -v`.

**(a) Baseline (T0).**

```bash
date -u +%FT%TZ | tee "$EV/T0.txt"
docker --context adagio-ssh compose -p tracedeck ps > "$EV/ps-before.txt"
docker --context adagio-ssh inspect tracedeck-otel-gateway > "$EV/inspect-before.json"
docker --context adagio-ssh logs --since 15m tracedeck-otel-gateway > "$EV/gw-log-before.txt" 2>&1
grep -cE 'Exporting failed|Dropping data|Will retry' "$EV/gw-log-before.txt"   # expect 0
gwm > "$EV/m-T0.txt"; gwsum < "$EV/m-T0.txt"
P=http://adagio.local:4350/api/datasources/proxy/uid/prometheus/api/v1/query
curl -sG $P --data-urlencode 'query=otelcol_exporter_queue_size' > "$EV/lgtm-internal-queue-T0.json"   # downstream (LGTM-internal collector), expect all "0"
```

**(b) Quiesce emitters.** The owner announces the window. Then:

- **largo:** end every Claude Code, Codex, Copilot CLI, OpenCode and agy session, and stop scheduled or headless agent runs (launchd agents, `/loop`, cron) that start CLIs.
  - `pgrep -fl 'claude|codex|copilot|opencode|agy'` must list no CLI process. Save it: `pgrep -fl … > "$EV/procs-largo.txt"`.
- **adagio:**
  - `ssh adagio 'Get-Process | ? { $_.ProcessName -match "claude|codex|copilot|opencode|agy|node" } | Select Id,ProcessName,StartTime'` → `"$EV/procs-adagio.txt"`.
  - End the CLI sessions. Disable Scheduled Tasks that launch agents (record each one you disable for re-enable).
  - Note: `node` also matches non-agent processes, so judge by command line, not name alone.
- **Unknown emitters** (VS Code Copilot, other hosts) are caught by the next step regardless of who they are.

Quiet-period proof:

```bash
gwm > "$EV/m-Q0.txt"; sleep 150; gwm > "$EV/m-Q1.txt"
diff <(gwsum < "$EV/m-Q0.txt" | grep receiver_accepted) <(gwsum < "$EV/m-Q1.txt" | grep receiver_accepted) && echo QUIET
```

- Why 150 s: Claude Code exports metrics every 60 s by default (`OTEL_METRIC_EXPORT_INTERVAL`, Claude Code monitoring docs), and 2 × 60 s + 30 s margin covers it.
- **Any change in `receiver_accepted_*` means an emitter is still live.** Find it in `docker logs --since 3m` (resource `service.name`, `host.name`) and repeat.

**(c) Prove the queues are empty.** All of the following must hold in `m-Q1.txt` and in a fresh scrape `m-Q2.txt` taken immediately before the stop:

| # | Check | Required value |
|---|---|---|
| c1 | `otelcol_exporter_queue_size{exporter="otlp_http/lgtm",data_type=~"traces\|logs\|metrics"}` and `{exporter="debug"}` | `0` for every series |
| c2 | Per signal, Σ`receiver_accepted_<sig>` over `receiver="otlp"` and `"otlp/tls"`, all transports | **equals** `exporter_sent_<sig>{exporter="otlp_http/lgtm"}` + `send_failed_<sig>` + `enqueue_failed_<sig>`. For traces, the same holds separately for `exporter="debug"`. |
| c3 | `send_failed_*`, `enqueue_failed_*` delta since T0 | `0`. Non-zero is a stop-the-line event (§6.3). |
| c4 | LGTM-internal collector `otelcol_exporter_queue_size` (Prometheus query in (a)) | all `0` |
| c5 | Gateway log since T0 | no `Exporting failed` / `Will retry` / `Dropping data` lines; last trace batch older than 150 s |

```bash
gwm > "$EV/m-Q2.txt"; gwsum < "$EV/m-Q2.txt" | tee "$EV/m-Q2-summary.txt"
python3 -I - "$EV/m-Q2.txt" <<'PY' | tee "$EV/reconcile-Q2.txt"
import re,sys,collections
v=collections.defaultdict(float)
for l in open(sys.argv[1]):
    m=re.match(r'^(otelcol_\w+?)(?:_total)?\{(.*)\}\s+(\S+)$',l)
    if not m: continue
    name,labels,val=m.groups(); L=dict(re.findall(r'(\w+)="([^"]*)"',labels))
    key=(name,L.get('exporter') or L.get('receiver',''),L.get('data_type',''))
    v[key]+=float(val)
ok=True
for sig in ('spans','log_records','metric_points'):
    acc=sum(x for (n,c,_),x in v.items() if n==f'otelcol_receiver_accepted_{sig}')
    for ex in ('otlp_http/lgtm','debug'):
        if ex=='debug' and sig!='spans': continue
        out=sum(v[(f'otelcol_exporter_{k}_{sig}',ex,'')] for k in ('sent','send_failed','enqueue_failed'))
        print(sig,ex,'accepted',acc,'out',out,'OK' if acc==out else 'MISMATCH'); ok&=acc==out
qs=[x for (n,c,_),x in v.items() if n=='otelcol_exporter_queue_size']
print('queue_size',qs,'OK' if qs and all(q==0 for q in qs) else 'NOT-EMPTY'); ok&=bool(qs) and all(q==0 for q in qs)
print('FLUSH-PROOF','PASS' if ok else 'FAIL')
PY
```

- **UNVERIFIED:** the label names (`receiver`, `exporter`, `data_type`) on this endpoint. Adjust the script in rehearsal against real output.
- The `data_type` label is not part of the key for exporter counters, because the counter name already carries the signal.
- **Stop only on `FLUSH-PROOF PASS`.**

**(d) Graceful stop, timeout 120 s.**

```bash
date -u +%FT%TZ | tee "$EV/T-stop.txt"
docker --context adagio-ssh stop -t 120 tracedeck-otel-gateway
```

- **Why 120 s:** after (c) the drain is expected to take < 1 s.
- The bound covers the worst case that can still arise in the seconds between `m-Q2` and SIGTERM:
  - ≤ 10 consumers each holding one in-flight request at the 30 s otlphttp `timeout`;
  - then the batch flush enqueues ≤ 1 request per pipeline, which gets one more 30 s attempt.
  - That is 2 × 30 s = 60 s, doubled for margin.
- The default 10 s would SIGKILL inside a single slow export.
- Use `docker stop`, not `compose up --force-recreate`, so the **same container's log survives** for (e). A recreate deletes the old container and its log.

**(e) Verify the shutdown.**

```bash
docker --context adagio-ssh logs --since "$(cat "$EV/T-stop.txt")" tracedeck-otel-gateway > "$EV/gw-shutdown-log.txt" 2>&1
grep -nE 'Received signal from OS|Starting shutdown\.\.\.|Shutdown complete\.' "$EV/gw-shutdown-log.txt"     # all three, in order
grep -cE 'Dropping data|Exporting failed|interrupted|ShutdownErr' "$EV/gw-shutdown-log.txt"                  # expect 0
docker --context adagio-ssh inspect tracedeck-otel-gateway --format '{{.State.ExitCode}} {{.State.OOMKilled}} {{.State.FinishedAt}}' | tee "$EV/exit.txt"   # expect "0 false …"
```

- `sent == accepted` is proven by `reconcile-Q2.txt` (the last scrape before the stop, taken in a proven-quiet state) together with zero drop lines at shutdown.
- An exit code of `137` means SIGKILL: the drain did not finish. That is stop-the-line.
- The counters reset with the process, so there is no post-stop scrape.

**(f) Downtime.** Record `T-stop`. The gateway stays down through §4.1-4.2 (normally < 2 min). The planned window is **10 min**.

### 3.4 Deploy-time loss accounting (measured)

The loss window is: old `Starting shutdown...` → new `Everything is ready. Begin running and processing data.`

```bash
grep -h -E 'Starting shutdown|Everything is ready' "$EV/gw-shutdown-log.txt" "$EV/gw-startup-log.txt" | tee "$EV/window.txt"
```

- With emitters quiesced, the expected loss is **0 items**.
- The proof is that `receiver_accepted_*` on the new process, scraped before §5 starts, equals only what the §4.3 probes sent.

### 3.5 Honest options to shrink the window

| Option | Real? | Notes |
|---|---|---|
| Quiesce emitters, then a clean drain (this runbook) | **Yes** | Zero loss by construction. Costs a maintenance window, but the client gates need session restarts anyway. |
| Short window with before/after accepted-vs-sent reconciliation, emitters live | Yes, but lossy | Requests refused during the window are lost or retried at the client's discretion (§3.6). The loss can only be bounded, not proven, because the gateway never sees what it refused. |
| `docker kill --signal=HUP` (in-process reload) | Real, faster | Same drain semantics (`reloadConfiguration` → `service.Shutdown`), and the process and host port mappings stay up. Requires the container to already see the new file: a single-file bind mount may still point at the **old inode** after `git pull` replaces the file (**UNVERIFIED** on Docker Desktop/WSL2). It also leaves the container's create-time state unchanged. Rehearse before use. |
| Start the new container first, then stop the old | **Not possible** | Fixed host ports 14317-14319 cannot be bound twice. Another port means a client config change, which is itself a cutover. |
| Temporarily add `file_storage` + persistent `sending_queue` | Real but pointless here | Needs a restart to add (the same problem one level down), a volume, and a second restart to remove. It protects the exporter queue, not the receive gap, and the receive gap is the only loss left after a quiesced drain. |

### 3.6 Emitters while the endpoint is down (loss you cannot drain)

- **OTel JS OTLP/HTTP exporters** (Claude Code, Copilot CLI; OpenCode's `@effect/opentelemetry` is **UNVERIFIED**) use a small hard-coded exponential back-off bounded by the export timeout, then **drop the batch**.
  - Sources: opentelemetry-js `experimental/packages/otlp-exporter-base/src/retrying-transport.ts` (MAX_ATTEMPTS / INITIAL_BACKOFF), and issue #6220 "Make OTLP exporter retry parameters configurable… connect failures (e.g., ECONNREFUSED)… perform a small, hard-coded exponential backoff retry and then drop the batch".
  - Retry on network errors was added by PR #6147. Whether each CLI's bundled SDK version has it is **UNVERIFIED**.
- **Codex** (Rust `opentelemetry-otlp`): retry behaviour on connect failure is **UNVERIFIED**.
- **agy hook:** `SimpleSpanProcessor` and `OTLPSpanExporter(timeout=5 s)` in a detached child (`tracecap/agy/agy_otel_hook.py`). No queue: a span emitted while the gateway is down is lost after ≤ 5 s.
- **Conclusion:** assume anything emitted during the window is lost. Quiescing is the only zero-loss method.

### 3.7 (f) If the metrics cannot be read: the minimal preparatory change

If §3.2 fails in Phase 0 (nothing on :8888 inside the namespace):

1. **Preparatory change** (its own PR into agentography `development`, or folded into PR #7 before merge). Add to `tracedeck/otel/collector.yaml`:

   ```yaml
   service:
     telemetry:
       metrics:
         level: normal
         readers:
           - pull:
               exporter:
                 prometheus:
                   host: 0.0.0.0
                   port: 8888
   ```

   - Still unpublished on the host; reachable from `tracedeck_default` and through the §3.2 namespace trick.
   - Alternative: a `periodic` reader with an `otlp` exporter to `http://otel-lgtm:4318`. This puts the gateway's own series into LGTM Prometheus (job `otelcol-contrib`, with the gateway's `service_instance_id`), which also feeds post-cutover monitoring. The exact config shape at v0.151.0 is **UNVERIFIED**; validate with `otelcol-contrib validate`.
2. **Deploying that change cannot itself be proven by metrics.** Prove it by evidence instead (all four required):
   - emitters quiesced, with `docker logs` showing no new trace batch for ≥ 150 s;
   - no `Exporting failed` / `Will retry` line in the gateway log for ≥ 5 min (`max_elapsed_time`), so no item is in retry;
   - `otel-lgtm` healthy;
   - LGTM-internal queue 0.

   From the code in §3.1 it follows that the batch (200 ms timeout) and the queue are empty: every accepted item reached an exporter attempt, and none failed, or a log line would exist. This is an **inference from code plus logs, not a measurement**, and must be reported as such.
3. **Then** run the full §3.3 for the content change, with metrics.
4. **Residual loss window of the prep restart:**
   - measured from the logs as in §3.4;
   - expected 0 because emitters are quiesced;
   - stated in the evidence as "not metrics-proven".

## 4. Deploy the collector change (adagio)

### 4.1 Pull and validate (gateway still stopped)

```bash
ssh adagio 'cd C:\Users\me\dev\agentography; git fetch origin; git status --short; git checkout development; git pull --ff-only; git log --oneline -1' | tee "$EV/adagio-pull.txt"
ssh adagio 'Select-String -Path C:\Users\me\dev\agentography\tracedeck\otel\collector.yaml -Pattern strip_opencode' | tee "$EV/strip-grep.txt"   # expect no output
ssh adagio 'docker run --rm -e OTEL_INGEST_KEY=x -v C:\Users\me\dev\agentography\tracedeck\otel\collector.yaml:/c.yaml:ro otel/opentelemetry-collector-contrib:0.151.0 validate --config=/c.yaml; "exit=$LASTEXITCODE"' | tee "$EV/validate.txt"
```

The `validate` command runs on adagio itself, so the bind path resolves there. Whether `validate` needs the TLS files present is **UNVERIFIED**; if it does, add the two cert mounts from `compose.yml`.

### 4.2 Start

Use the repo's lifecycle (`tracedeck/README.md`: `docker compose --env-file .env -f compose.yml …`), scoped to the one service:

```bash
date -u +%FT%TZ | tee "$EV/T-start.txt"
docker --context adagio-ssh start tracedeck-otel-gateway
```

- `start` re-establishes the bind mounts, so the container reads the pulled file.
- `compose up -d --no-deps otel-gateway` would **not** recreate the container: the compose config hash covers `compose.yml`, not the content of the mounted `collector.yaml`.
- Use `--force-recreate` only if the container must be rebuilt, and then on adagio: `ssh adagio 'cd C:\Users\me\dev\agentography\tracedeck; docker compose --env-file .env -f compose.yml up -d --no-deps --force-recreate --timeout 120 otel-gateway'`.

Then confirm the running config and capture the startup log:

```bash
docker --context adagio-ssh cp tracedeck-otel-gateway:/etc/otelcol-contrib/config.yaml - | tar -xO | grep -c strip_opencode    # expect 0
docker --context adagio-ssh logs --since "$(cat "$EV/T-start.txt")" tracedeck-otel-gateway > "$EV/gw-startup-log.txt" 2>&1
grep -n 'Everything is ready' "$EV/gw-startup-log.txt"
```

### 4.3 Health: synthetic authenticated probes with a unique marker

```bash
KEY=$(ssh adagio 'Select-String -Path C:\Users\me\dev\agentography\tracedeck\.env -Pattern "^OTEL_INGEST_KEY=" | % { $_.Line.Split("=",2)[1] }' | tr -d '\r')
MK=cutover-$(date -u +%Y%m%dT%H%M%SZ)-$(openssl rand -hex 3); echo "$MK" > "$EV/marker.txt"
TID=$(openssl rand -hex 16); SID=$(openssl rand -hex 8); NOW=$(python3 -I -c 'import time;print(time.time_ns())')
curl -sS -o "$EV/probe-traces.out" -w '%{http_code}\n' http://adagio.local:14318/v1/traces -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' -d @- <<JSON | tee "$EV/probe-traces.code"
{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"opencode-cutover-probe"}}]},
 "scopeSpans":[{"scope":{"name":"cutover"},"spans":[{"traceId":"$TID","spanId":"$SID","name":"cutover.probe","kind":1,
 "startTimeUnixNano":"$NOW","endTimeUnixNano":"$((NOW+1000000))",
 "attributes":[{"key":"ai.prompt","value":{"stringValue":"$MK"}},{"key":"cutover.marker","value":{"stringValue":"$MK"}}]}]}]}]}
JSON
curl -sS -o "$EV/probe-logs.out" -w '%{http_code}\n' http://adagio.local:14318/v1/logs -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' -d @- <<JSON | tee "$EV/probe-logs.code"
{"resourceLogs":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"cutover-probe"}}]},
 "scopeLogs":[{"scope":{"name":"cutover"},"logRecords":[{"timeUnixNano":"$NOW","severityText":"INFO","body":{"stringValue":"$MK"}}]}]}]}
JSON
curl -sS -o /dev/null -w '%{http_code}\n' http://adagio.local:14318/v1/traces -H 'Content-Type: application/json' -d '{}'   # negative: no auth -> expect 401
sleep 20
G=http://adagio.local:4350/api/datasources/proxy/uid
curl -sS "$G/tempo/api/traces/$TID" > "$EV/tempo-probe.json"
python3 -I -c 'import json,sys;d=json.dumps(json.load(open(sys.argv[1])));print("ai.prompt kept" if "ai.prompt" in d and sys.argv[2] in d else "ai.prompt MISSING")' "$EV/tempo-probe.json" "$MK"
curl -sSG "$G/loki/loki/api/v1/query_range" --data-urlencode "query={service_name=\"cutover-probe\"} |= \"$MK\"" --data-urlencode since=10m > "$EV/loki-probe.json"
grep -c "$MK" "$EV/loki-probe.json"   # expect >=1
```

Pass criteria:

- HTTP 200 on both probes, and 401 on the unauthenticated one.
- Tempo returns the trace, and **`ai.prompt` = marker is present on a `service.name` matching `^opencode`.**
  - Negative control: run the same trace probe **before** §3.3(d) on the old config and expect `ai.prompt MISSING`. That is a declared failure, so it reports PASS.
- Loki returns the marker.
- Repeat the trace probe once against `https://adagio.local:14319` with `--cacert ~/.agentography/certs/ca.pem`.

## 5. Client-side cutover, per host

### 5.1 Pull dot-agents (Copilot shim goes live here)

```bash
# largo
git -C ~/.agents fetch origin && git -C ~/.agents status --short && git -C ~/.agents pull --ff-only && cat ~/.agents/VERSION   # expect 0.13.0
grep -n CAPTURE ~/.agents/bin/agent-otel.sh
```

```bash
# adagio (PowerShell via ssh)
ssh adagio 'git -C $HOME\.agents pull --ff-only; Get-Content $HOME\.agents\VERSION; Select-String -Path $HOME\.agents\bin\agent-otel.ps1 -Pattern CAPTURE'
```

### 5.2 Apply the gates

1. **Raw-bodies dir.** Write it to `~/.agents/local/.env` (largo: the volume chosen in §1.4) and create it:

   ```bash
   echo 'AGENT_OTEL_RAW_BODIES_DIR=/Volumes/<vol>/otel-raw-bodies' >> ~/.agents/local/.env
   mkdir -p /Volumes/<vol>/otel-raw-bodies
   ```

   Do the same on adagio, or accept the contract default (`$HOME\.agentography\otel-raw-bodies`, created with `New-Item -ItemType Directory -Force`).

2. **Claude settings merge.** Dry run, then write:

   ```bash
   bash ~/.agents/scripts/bootstrap-symlinks.sh -n | tee "$EV/bootstrap-dry-largo.txt"
   bash ~/.agents/scripts/bootstrap-symlinks.sh
   ```

   On adagio: `pwsh -File $HOME\.agents\scripts\bootstrap-symlinks.ps1 -n`, then without `-n`. Then check:

   ```bash
   grep -nE 'OTEL_LOG_|RAW_API_BODIES|CONTENT_MAX' ~/.claude/settings.json   # RAW_API_BODIES must show file:/Volumes/<vol>/… (literal, resolved), never ${…} and never /Users/…
   ```

   The merge refuses (exit 3) if a placeholder is unresolved. That is a stop.

3. **Codex: by hand, because bootstrap `KEEP`s the existing `~/.codex/config.toml`.** Back up the file, then in its `[otel]` table set:
   - `log_user_prompt = true`
   - `log_agent_responses = true`
   - `log_guardian_assessments = true`

   Add `[otel.tool_result]` with `max_bytes = 1048576`, exactly as in `settings/global/codex-config.toml`. Do this on both hosts (adagio `$HOME\.codex\config.toml`) and verify:

   ```bash
   cp ~/.codex/config.toml "$EV/codex-config.largo.bak"
   python3 -I -c 'import tomllib,sys;o=tomllib.load(open(sys.argv[1],"rb"))["otel"];print(o.get("log_user_prompt"),o.get("log_agent_responses"),o.get("log_guardian_assessments"),o.get("tool_result"))' ~/.codex/config.toml   # expect True True True {'max_bytes': 1048576}
   ```

   Whether `codex-app-server` reads the same file is **UNVERIFIED**.

4. **agy hook.** It runs from the agentography checkout that `AGENTOGRAPHY_HOME` points at, on each host where agy runs. Pull that checkout to the merged `development`.

### 5.3 Restart

- Running CLI processes keep their old environment and config. The settings `env` is applied at session start; whether Claude Code re-applies `env` on a settings hot reload is **UNVERIFIED**, so treat a restart as required.
- Start **new** sessions only after §5.2 completes on that host.
- Re-enable any Scheduled Tasks or launchd jobs disabled in §3.3(b).

### 5.4 Per-CLI live verification (one marker per CLI, sent as the first prompt)

Set `G=http://adagio.local:4350/api/datasources/proxy/uid` and `MK=$(cat "$EV/marker.txt")`, and prompt each CLI with `cutover check $MK-<cli>: run "echo $MK-<cli>"`.

| CLI | Query | Pass |
|---|---|---|
| Claude Code (prompt) | `curl -sSG $G/loki/loki/api/v1/query_range --data-urlencode 'query={service_name="claude-code"} \|= "'$MK-claude'"' --data-urlencode since=15m` | ≥ 1 line with `event_name="user_prompt"` carrying the marker text |
| Claude Code (tool content) | same, `\|= "echo '$MK-claude'"` | a `tool_result` / `tool_decision` event carrying the Bash input. Attribute names are **UNVERIFIED**; record what appears. |
| Claude Code (raw body) | `grep -rl "$MK-claude" "$AGENT_OTEL_RAW_BODIES_DIR" \| head` | ≥ 1 file. Size not truncated at 60 KB (`ls -l`). Loki event carries `body_ref` (**UNVERIFIED** name). |
| Codex | `query={service_name="codex_cli_rs"} \|= "'$MK-codex'"` | `codex.user_prompt` carries the prompt text |
| Copilot CLI | Tempo search `curl -sSG $G/tempo/api/search --data-urlencode 'q={ span.gen_ai.input.messages =~ ".*'$MK-copilot'.*" }' --data-urlencode limit=5` | ≥ 1 trace. Service name **UNVERIFIED**; also check `gen_ai.output.messages`. |
| OpenCode | `q={ resource.service.name="opencode" && span.ai.prompt =~ ".*'$MK-opencode'.*" }` | ≥ 1 trace |
| agy | `q={ resource.service.name="agy" && span.gen_ai.tool.call.arguments =~ ".*'$MK-agy'.*" }` | ≥ 1 trace. Also `span.gen_ai.input.messages`. The tool result in `agy.transcript.row` is **UNVERIFIED** (field names). |

Save each raw response as `"$EV/verify-<cli>.json"`. Delete the test conversations or sessions afterwards.

## 6. Acceptance, evidence, stop-the-line, rollback, incident, monitoring, release

### 6.1 Acceptance criteria (mechanically checkable)

| # | Criterion | Evidence file |
|---|---|---|
| A1 | `QUIET` printed (no `receiver_accepted_*` delta over 150 s) | `m-Q0.txt`, `m-Q1.txt` |
| A2 | `FLUSH-PROOF PASS` | `reconcile-Q2.txt` |
| A3 | `Received signal`, `Starting shutdown...`, `Shutdown complete.` in order; 0 drop lines; exit code 0, not OOM | `gw-shutdown-log.txt`, `exit.txt` |
| A4 | Running config has 0 `strip_opencode`; `Everything is ready` logged | `gw-startup-log.txt` |
| A5 | Downtime (`window.txt`) ≤ 10 min | `window.txt` |
| A6 | Probes 200/200/401, Tempo `ai.prompt kept`, Loki marker found, TLS probe 200 | `probe-*.code`, `tempo-probe.json`, `loki-probe.json` |
| A7 | New-process `receiver_accepted_*` before §5 = probe counts only | `m-post-probe.txt` (`gwm` after §4.3) |
| A8 | Each CLI row in §5.4 passes | `verify-*.json` |
| A9 | Raw-bodies dir on the agreed volume; pruner installed | `settings.json` grep, `launchctl list`/`Get-ScheduledTask` output |

Evidence directory: `~/cutover-evidence/<UTC stamp>/` on largo. Copy it to the PR as a comment summary, and link it from the kb run note.

### 6.2 Reporting rule

Line 1 of the cutover report states the loss result, e.g.:

- `NO TELEMETRY LOSS: FLUSH-PROOF PASS (reconcile-Q2.txt), 0 drop lines at shutdown, 0 accepted during window.`
- or `TELEMETRY LOSS: <n> items, <signal>, <evidence>`.

### 6.3 Stop-the-line triggers

Abort, roll back the current step, and tell the owner first if any of these occurs:

- `QUIET` cannot be reached within 15 min.
- `FLUSH-PROOF FAIL`, or a non-zero queue that does not drain within 5 min.
- Any `Dropping data` line, or exit code 137.
- `otel-lgtm` unhealthy.
- Gateway not ready within 10 min of `T-stop`.
- The opencode probe's `ai.prompt` missing after cutover.
- Raw-bodies dir resolving to `/Users/…` on largo, or a target volume below the §1.4 threshold.
- The settings merge exiting non-zero.

### 6.4 Rollback per step

| Step | Rollback |
|---|---|
| Merge | Revert the merge commit on `development` by PR (with its own MINOR bump per org rule). |
| §3.3(d) stop | `docker --context adagio-ssh start tracedeck-otel-gateway` (old file still in place if §4.1 has not run). |
| §4.1 pull | `ssh adagio 'git -C C:\Users\me\dev\agentography checkout 29f9c6c -- tracedeck/otel'`, then `docker stop -t 120` + `start`. Or `git revert` on `development` and pull. |
| §4.2 start fails | Same as §4.1 rollback. Prior image unchanged (same tag). |
| §5.2 Claude | Restore the `~/.claude/settings.json.pre-merge.<ts>` backup the merge script writes. |
| §5.2 Codex | `cp "$EV/codex-config.largo.bak" ~/.codex/config.toml` (and the adagio backup). |
| §5.1 Copilot shim | `git -C ~/.agents checkout <previous sha> -- bin/agent-otel.sh bin/agent-otel.ps1`. |
| Raw bodies | Remove `OTEL_LOG_RAW_API_BODIES` from the live settings by re-running the merge after reverting, and delete the dir contents only on owner instruction. |

### 6.5 Incident rule

`tracedeck-otel-gateway` is an adagio service container. If it is not serving (no `Everything is ready`, or the probes fail) for longer than the **planned 10 min window**:

- open an incident note under `incident/` in kb at once: **SEV-4**, or **SEV-5** if the Docker engine itself is down;
- restore service first (rollback §6.4);
- add the row to `incident/incident-run-ledger-append-only`.

### 6.6 Post-cutover monitoring (first 7 days)

- **Payload size:** use the gateway metric `otelcol_exporter_queue_batch_send_size_bytes`, or `processor_batch_batch_send_size_bytes` via `gwm`, daily. Alert on > 4 MiB per request (**UNVERIFIED**: Tempo/Loki ingest limits for 1 MiB attributes, e.g. Tempo `max_attribute_bytes` and Loki line limits in `otel-lgtm` 0.28.0). Check for truncation or rejects in `docker logs tracedeck-otel-lgtm`.
- **Tempo and LGTM volume growth:**
  - `docker --context adagio-ssh system df -v | grep tracedeck-lgtm-data` daily;
  - also the WSL2 vhdx size on adagio.
- **Raw-bodies growth:** `du -sh "$AGENT_OTEL_RAW_BODIES_DIR"` and `df -h` of its volume daily on largo, and the PowerShell equivalent on adagio. Stop and prune if free space falls below 20 GiB.
- **Gateway log churn:** the debug exporter now prints content, so expect the 3 × 10 MB rotation to cycle faster. That is fine, but take shutdown evidence promptly in future cutovers.

### 6.7 Release records (same session as each release commit)

1. agentography 0.8.0 and dot-agents 0.13.0: version bump + `CHANGELOG.md` entry in the merge-into-`development` commit.
2. Write to all four surfaces:
   - project kb `projects/<project>/releases/<project>-release-log-append-only` (CHANGELOG section verbatim + `git log --no-merges <prev>..<this>`)
   - global kb `releases/org-release-log-append-only` (one row each)
   - project memory `<project>_release_log.md`
   - global memory `~/.claude/projects/-Users-derp/memory/release_log.md`
3. Write the cutover run note, with the evidence path and line-1 loss result, to the kb note "CLI Telemetry Content Gates — Inventory and ON-flip PRs (2026-12-11)".

## 7. Unverified items and rehearsal

### 7.1 Must be confirmed during rehearsal or Phase 0

1. The gateway serves `localhost:8888`, and the namespace-join scrape (§3.2) works through the ssh context. The `curlimages/curl` tag exists.
2. Metric names, labels, and the presence or absence of `_total` on that endpoint. The reconciliation script parses real output.
3. `otelcol-contrib validate` works without the TLS files mounted.
4. `docker start` after `git pull` serves the new `collector.yaml` (bind mount re-established at start), and the same for a SIGHUP reload, if that option is considered.
5. Drain behaviour matches §3.1: `Starting shutdown...` / `Shutdown complete.`, exit 0, sent == accepted under load.
6. Client behaviour while the gateway is down: Claude Code / Copilot (OTel JS) retry window, Codex Rust exporter retry, OpenCode effect exporter. Measure by sending a marker during a deliberate 30 s outage of the **rehearsal** container.
7. Claude Code: settings `env` hot reload; raw-bodies dir auto-create; event and attribute names for tool content and `body_ref`; files untruncated.
8. Copilot CLI service name and content attribute names; `codex-app-server` reads `~/.codex/config.toml`.
9. agy transcript row carries the tool result for tool steps.
10. Tempo/Loki in `otel-lgtm` 0.28.0 accept 1 MiB attributes or log bodies.
11. Raw-body growth rate per active session, which sets the 7-day / 10 GiB pruning values.

### 7.2 Rehearsal on a throwaway collector (adagio, PowerShell over ssh)

Same image, the **new** config, distinct ports above 10000, on `tracedeck_default`. First check that the ports are free: `ssh adagio 'Get-NetTCPConnection -LocalPort 31417,31418,31888 -ErrorAction SilentlyContinue'` must return nothing.

```bash
ssh adagio 'cd C:\Users\me\dev\agentography\tracedeck; docker run -d --name tracedeck-otel-rehearsal --network tracedeck_default -e OTEL_INGEST_KEY=rehearsal-key -p 0.0.0.0:31417:4317 -p 0.0.0.0:31418:4318 -v ${PWD}\otel\collector.yaml:/etc/otelcol-contrib/config.yaml:ro -v $HOME\.agentography\certs\server.pem:/etc/otelcol-contrib/certs/server.pem:ro -v $HOME\.agentography\certs\server-key.pem:/etc/otelcol-contrib/certs/server-key.pem:ro otel/opentelemetry-collector-contrib:0.151.0 --config=/etc/otelcol-contrib/config.yaml'
```

Steps:

1. **R1 metrics:** repeat §3.2 with `--network container:tracedeck-otel-rehearsal`. This confirms 7.1 items 1-2.
2. **R2 load:**

   ```bash
   docker --context adagio-ssh run --rm --network tracedeck_default ghcr.io/open-telemetry/opentelemetry-collector-contrib/telemetrygen:v0.151.0 traces --otlp-endpoint tracedeck-otel-rehearsal:4318 --otlp-http --otlp-insecure --otlp-header 'Authorization="Bearer rehearsal-key"' --traces 5000 --rate 500 --telemetry-attributes "cutover.marker=\"rehearsal-$MK\""
   ```

   The telemetrygen flags are **UNVERIFIED**; check `--help`. Then, **while it runs**, stop with `docker --context adagio-ssh stop -t 120 tracedeck-otel-rehearsal` and check:
   - `Starting shutdown...` → `Shutdown complete.`;
   - exit 0;
   - 0 drop lines;
   - the last scrape's accepted == the Tempo count of `{ span.cutover.marker = "rehearsal-…" }` spans.

   This data lands in the real Tempo, tagged with the marker.
3. **R3 quiesced drain:** repeat with load stopped first. Expect `FLUSH-PROOF PASS` and a drain under 1 s (the gap between the shutdown log lines).
4. **R4 negative (declared failure):**
   - Run a second rehearsal container whose config sets `otlp_http/lgtm.endpoint` to an unused port (`http://otel-lgtm:31999`). Changing that endpoint is the only edit.
   - Load it, then stop with `-t 120`.
   - **PASS = exactly** `Exporting failed. Dropping data.` with `dropped_items` > 0, and the shutdown completing before 120 s. This proves drop lines are detectable.
   - Then stop with `-t 5` under the same load. **PASS = exit 137**, which proves the SIGKILL signal is detectable.
5. **R5 client outage behaviour (7.1 item 6):**
   - Point one throwaway CLI process at `http://adagio.local:31418` (rehearsal container) via process environment only.
   - Stop the container for 30 s while sending a marker prompt, start it again, and record whether the marker arrives.
6. **Cleanup:** `docker --context adagio-ssh rm -f tracedeck-otel-rehearsal` (plus the R4 container). Close every process you started. Record the run in kb.

Rehearsal evidence: `~/cutover-evidence/rehearsal-<UTC stamp>/`.

## 8. Sources (checked 2026-12-11)

- OpenTelemetry Collector source at tag `v0.151.0`, https://github.com/open-telemetry/opentelemetry-collector/tree/v0.151.0:
  - `otelcol/collector.go`, `service/service.go`, `service/internal/graph/graph.go`
  - `processor/batchprocessor/batch_processor.go`
  - `exporter/exporterhelper/internal/{base_exporter.go,queue_sender.go,retry_sender.go,queue/memory_queue.go,queue/async_queue.go}`
  - `exporter/otlphttpexporter/factory.go`, `config/configretry/backoff.go`
  - `service/telemetry/otelconftelemetry/factory.go`, `service/internal/metadata/generated_feature_gates.go`
  - `exporter/exporterhelper/documentation.md`, `receiver/receiverhelper/documentation.md`, `processor/batchprocessor/documentation.md`
- otelcol-contrib v0.151.0 distribution manifest (core components at v0.151.0): https://github.com/open-telemetry/opentelemetry-collector-releases/blob/v0.151.0/distributions/otelcol-contrib/manifest.yaml
- opentelemetry-js OTLP exporter retry:
  - https://github.com/open-telemetry/opentelemetry-js/issues/6220
  - https://github.com/open-telemetry/opentelemetry-js/issues/6147
  - `experimental/packages/otlp-exporter-base/src/retrying-transport.ts`
- Docker: `docker stop` default timeout 10 s then SIGKILL; compose `stop_grace_period` default 10 s (Docker CLI and Compose reference; not re-fetched for this runbook, so UNVERIFIED for Docker 29.8.2 / compose 5.6.0. The observed `StopTimeout=<nil>` is consistent with that default).
- Claude Code monitoring (`OTEL_METRIC_EXPORT_INTERVAL` default 60000 ms, `OTEL_LOG_*`): https://code.claude.com/docs/en/monitoring-usage (as cited in the kb inventory note).
- Live inspection of adagio (read-only), 2026-12-11 ~23:15Z: `docker --context adagio-ssh compose -p tracedeck ps`, `inspect`, `logs`, `stats`, `docker info`; adagio `git log`, `Get-Content compose.yml`, `Get-PSDrive C`; Grafana datasource proxy GETs.
