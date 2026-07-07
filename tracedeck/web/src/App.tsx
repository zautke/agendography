import { useEffect, type ReactNode } from "react";
import { NavLink, Route, Routes } from "react-router";
import { bootstrapDataSource } from "./lib/bootstrap";
import { SessionListPage } from "./routes/SessionListPage";
import { SessionPage } from "./routes/SessionPage";
import { GrafanaPage } from "./routes/GrafanaPage";
import { ConnectionBadge } from "./components/shared/ConnectionBadge";

export default function App() {
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let cancelled = false;
    void bootstrapDataSource().then((close) => {
      if (cancelled) {
        close();
        return;
      }
      cleanup = close;
    });
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, []);

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-11 shrink-0 items-center gap-6 border-b border-[var(--color-border-primary)] bg-[var(--color-bg-secondary)] px-5">
        <span className="font-mono text-[13px] font-semibold tracking-[var(--letter-spacing-wide)] text-[var(--color-text-primary)]">
          tracedeck
        </span>
        <nav className="flex items-center gap-4 text-[13px]">
          <AppNavLink to="/">Sessions</AppNavLink>
          <AppNavLink to="/grafana">Grafana</AppNavLink>
        </nav>
        <div className="ml-auto">
          <ConnectionBadge />
        </div>
      </header>
      <main className="min-h-0 flex-1">
        <Routes>
          <Route path="/" element={<SessionListPage />} />
          <Route path="/session/:sessionKey" element={<SessionPage />} />
          <Route path="/grafana" element={<GrafanaPage />} />
        </Routes>
      </main>
    </div>
  );
}

function AppNavLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <NavLink
      to={to}
      end
      className={({ isActive }) =>
        isActive
          ? "text-[var(--color-text-primary)]"
          : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
      }
    >
      {children}
    </NavLink>
  );
}
