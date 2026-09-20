const GRAFANA_PORT = import.meta.env.VITE_GRAFANA_PORT;
const METRICS_UID = import.meta.env.VITE_GRAFANA_DASH_METRICS_UID;
const TRACES_UID = import.meta.env.VITE_GRAFANA_DASH_TRACES_UID;

/** Values come from apps/tracedeck/.env (GRAFANA_PORT, GRAFANA_DASH_*_UID) per
 *  env-ssot.md, injected at build time via vite.config.ts's `define` — no
 *  literal duplication here, single edit point in .env. */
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
