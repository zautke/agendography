const GRAFANA_PORT = 12300;
const METRICS_UID = "tracedeck-metrics";
const TRACES_UID = "tracedeck-traces";

/** Values above come from apps/tracedeck/.env (GRAFANA_PORT, GRAFANA_DASH_*_UID)
 *  per env-ssot.md — Vite has no client-side .env read at request time for an
 *  iframe src, so this mirrors the same frozen constants vite.config.ts reads
 *  server-side; both must be edited together if the .env values ever change. */
export function GrafanaPage() {
  return (
    <div className="grid h-full grid-rows-2 gap-px bg-[var(--color-border-primary)]">
      <iframe
        title="tracedeck metrics"
        className="h-full w-full border-0 bg-[var(--color-bg-primary)]"
        src={`http://localhost:${GRAFANA_PORT}/d/${METRICS_UID}?kiosk`}
      />
      <iframe
        title="tracedeck traces"
        className="h-full w-full border-0 bg-[var(--color-bg-primary)]"
        src={`http://localhost:${GRAFANA_PORT}/d/${TRACES_UID}?kiosk`}
      />
    </div>
  );
}
