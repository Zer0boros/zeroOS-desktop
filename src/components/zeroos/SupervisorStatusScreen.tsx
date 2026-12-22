import { supervisorScreen, type SupervisorView } from "@/lib/zeroos/supervisorConnection";

/** AppShell's Supervisor gate: the startup splash or the "Supervisor unavailable" card. Null once the app can show. */
export function SupervisorStatusScreen({ view }: { view: SupervisorView }) {
  const screen = supervisorScreen(view);
  if (screen === "app") return null;
  if (screen === "starting") {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg px-6 text-fg">
        <div className="zero-entry-feedback text-center" role="status">
          <p className="text-sm text-muted">Connecting to the local Supervisor…</p>
        </div>
      </div>
    );
  }
  const runtimeUnavailable = screen === "runtime-unavailable";
  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg px-6 text-fg">
      <div className="zero-panel w-full max-w-md rounded-2xl bg-elevated p-7" role="status" aria-live="polite">
        <p className="text-[11px] font-medium tracking-[0.14em] text-fail uppercase">Supervisor unavailable</p>
        <h1 className="mt-3 text-2xl font-semibold">{runtimeUnavailable ? 'zeroOS runtime status is unavailable.' : 'zeroOS control service is not running.'}</h1>
        <p className="mt-2 text-sm text-muted">{runtimeUnavailable ? 'The local service is reachable. Retrying runtime status…' : 'Open zeroOS on this Mac, then refresh this page.'}</p>
        <p className="mt-4 text-xs text-subtle">{view.error}</p>
      </div>
    </div>
  );
}
