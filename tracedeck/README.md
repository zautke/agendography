# TraceDeck Agent Integration Manual

TraceDeck is the organization's local trace observability endpoint. Agents use
this document to connect a project, verify delivery, and avoid allocating a port
that conflicts with another application.

## Running Stack

The root `compose.yml` is the only lifecycle definition.

```powershell
docker compose --env-file .env -f compose.yml up -d --build
docker compose --env-file .env -f compose.yml down
```

The `tracedeck-lgtm-data` named volume persists Grafana, Loki, Tempo, and
Prometheus data across normal `down` and `up` operations. Do not add `--volumes`
unless deletion of all retained telemetry is intentional.

| Surface | Host endpoint | Container endpoint | Purpose |
|---|---|---|---|
| TraceDeck | `http://adagio.local:14551` | `app:14550` | Captured agent sessions |
| Grafana LGTM | `http://adagio.local:4350` | `otel-lgtm:3000` | Logs and traces |
| OTLP/gRPC | `adagio.local:14317` | `otel-gateway:4317` | Authenticated OTLP ingest |
| OTLP/HTTP | `http://adagio.local:14318` | `otel-gateway:4318` | Authenticated OTLP ingest |

**Address every surface as `adagio.local`, without exception** — including from
adagio itself. `adagio.local` is the name; the address it currently resolves to
is not, and rebinding it must not require an edit anywhere in this repo. Do not
substitute `localhost`, `127.0.0.1`, or a literal IP, even when it would work
for the machine you happen to be on: a config written that way is wrong the
moment it is read from another host, which is exactly what these endpoints are
for. Containers on a compose network still address each other by service name.

All published ports bind `0.0.0.0`. A service bound to loopback is invisible to
every other machine, which for a shared observability endpoint is a defect.

## Ingest Credential

The local `.env` file is the single source of truth (SSoT) for
`OTEL_INGEST_KEY`. Never copy its value into this README or the knowledge base.
Use the value as an HTTP `Authorization: Bearer <key>` header. The gateway
rejects missing or incorrect credentials with HTTP 401.

## Codex Producer

The active Codex configuration is:

- SSoT: `C:\Users\me\.agents\settings\global\codex-config.toml`
- Live symlink: `C:\Users\me\.codex\config.toml`
- Block: `[otel]`, `[otel.exporter.otlp-http]`, and
  `[otel.trace_exporter.otlp-http]`

Use this shape, replacing `<YOUR_INGEST_KEY>` from TraceDeck's `.env`:

```toml
[otel]
environment = "production"
log_user_prompt = false

[otel.exporter.otlp-http]
endpoint = "http://adagio.local:14318/v1/logs"
protocol = "binary"
headers = { "Authorization" = "Bearer <YOUR_INGEST_KEY>" }

[otel.trace_exporter.otlp-http]
endpoint = "http://adagio.local:14318/v1/traces"
protocol = "binary"
headers = { "Authorization" = "Bearer <YOUR_INGEST_KEY>" }
```

Start a new Codex process after changing the configuration. Exporters batch and
flush asynchronously when the process exits.

## Generic OTLP Producer

Prefer standard OpenTelemetry environment variables when the project's SDK
supports them. Replace the host and key for the producer's network context.

```dotenv
OTEL_SERVICE_NAME=my-project
OTEL_RESOURCE_ATTRIBUTES=deployment.environment=production,service.namespace=braisenly
OTEL_EXPORTER_OTLP_ENDPOINT=http://adagio.local:14318
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer <YOUR_INGEST_KEY>
```

If an SDK requires signal-specific endpoints, use:

```dotenv
OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=http://adagio.local:14318/v1/logs
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://adagio.local:14318/v1/traces
```

Set `service.name` to the stable project slug. Add environment and instance
attributes, but do not put secrets, prompts, or user content in resource
attributes. Instrument application boundaries and external calls; do not invent
spans solely to make dashboards look busy.

## Agent Linking Procedure

Canonical KB entry points:

- Port SSoT: `memory://reference/organization-port-map`
- Registration protocol: `memory://protocols/organization-port-registration-protocol`
- TraceDeck integration: `memory://projects/tracedeck/trace-deck-agent-integration-manual`

1. Read the organization port map and port-registration protocol in the agentic
   knowledge base before changing any published port.
2. Reserve new ports in the organization map before adding them to project
   configuration.
3. Put every project-specific endpoint and port in the project's `.env` SSoT.
4. Configure the producer with a stable `service.name` and the correct network
   form of the TraceDeck host.
5. Start the project and emit one representative trace and one log record.
6. Verify the trace in Grafana and confirm its service name, environment,
   timestamps, span hierarchy, and attributes.
7. Record the project integration in the KB and link it to the TraceDeck project
   node, organization port map, and registration protocol.

## Verification

Check the stack and endpoints:

```powershell
docker compose --env-file .env -f compose.yml ps
Invoke-WebRequest http://adagio.local:14551/healthz -UseBasicParsing
Invoke-WebRequest http://adagio.local:4350/api/health -UseBasicParsing
```

An empty protobuf request is sufficient to validate gateway authentication:

```powershell
$key = (Get-Content .env | Where-Object { $_ -like 'OTEL_INGEST_KEY=*' }).Split('=', 2)[1]
Invoke-WebRequest -Method Post `
  -Uri http://adagio.local:14318/v1/traces `
  -Headers @{ Authorization = "Bearer $key" } `
  -ContentType application/x-protobuf `
  -Body ([byte[]]@())
```

Expected result: HTTP 200 with the header and HTTP 401 without it.

## Anti-Patterns

- Do not expose LGTM's internal OTLP receiver directly; use the authenticated gateway.
- Do not commit `.env` or an ingest key to project documentation.
- Do not allocate a port without updating the organization port map first.
- Do not use `docker compose down --volumes` during routine operation.
- Do not use `localhost`, `127.0.0.1`, or a literal IP anywhere — always `adagio.local`.
- Do not duplicate port values in Compose, source code, and documentation; interpolate `.env`.

## Evolution Log

| Date | Change | Trigger |
|---|---|---|
| 2026-07-16 | Created agent integration manual for Codex, generic OTLP producers, lifecycle, authentication, and port registration. | TraceDeck persistent-stack deployment and organization-wide onboarding requirement. |
