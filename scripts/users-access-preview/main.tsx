// PREVIEW ONLY entry. The guard must evaluate before any zeroOS module.
// Every mode renders the complete real AppShell and opens Users & Access; they differ only
// in the UsersAccessAdapter, chosen when the preview server starts
// (USERS_ACCESS_PREVIEW_ADAPTER=synthetic | unavailable | identity). There is no query or
// storage switch. `identity` uses the unchanged production adapter against the real
// Identity route on disposable data (scripts/identity-preview/server.ts). Own sessions are
// reached in the shell through Settings → Access (User seat).
// Nothing here is reachable from the production build.
import "./apiGuard";
import React, { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppShell } from "@/components/zeroos/AppShell";
import { useZeroOS } from "@/lib/zeroos/store";
import { UsersAccessAdapterProvider } from "@/components/zeroos/users-access/shared";
import { createSyntheticAdapter, createSyntheticStore, DEFAULT_CONTROLS, type PreviewControls } from "./fixtures";
import "@/styles.css";

// Preview-only handle so the capture driver can select synthetic seats/screens.
(window as unknown as { __zeroPreview: unknown }).__zeroPreview = { store: useZeroOS };

declare const __USERS_ACCESS_PREVIEW_ADAPTER__: "synthetic" | "unavailable" | "identity";
const mode = __USERS_ACCESS_PREVIEW_ADAPTER__;
const store = createSyntheticStore();

const OPTIONS: { key: keyof PreviewControls; label: string; values: string[] }[] = [
  { key: "directory", label: "Directory", values: ["ready", "unavailable", "offline"] },
  { key: "hold", label: "Recovery hold", values: ["none", "unknown-targets", "proved-targets"] },
  { key: "outcome", label: "Commit result", values: ["confirmed", "failed", "unknown", "refused"] },
  { key: "reviewSeconds", label: "Review expiry (s)", values: ["120", "5"] },
];

function SyntheticPreview({ children }: { children: React.ReactNode }) {
  const [controls, setControls] = useState<PreviewControls>(() => ({ ...DEFAULT_CONTROLS }));
  // A new adapter identity per control change makes every view reload, like a context change.
  const adapter = useMemo(() => createSyntheticAdapter(store, controls), [controls]);
  return (
    <UsersAccessAdapterProvider adapter={adapter}>
      {children}
      <details className="zero-panel fixed bottom-3 left-3 z-40 max-w-[min(92vw,20rem)] rounded-xl bg-elevated p-3 text-xs text-muted shadow-soft" data-preview-tray>
        <summary className="cursor-pointer font-medium text-warn">Synthetic preview · no real accounts</summary>
        <p className="mt-2">Changes only in-memory sample data in this tab. Not zeroOS, not a security implementation.</p>
        <div className="mt-2 grid gap-1.5">
          {OPTIONS.map((option) => (
            <label key={option.key} className="flex items-center justify-between gap-2">
              <span>{option.label}</span>
              <select
                data-control={option.key}
                className="zero-field h-8 rounded-sm border border-border bg-elevated px-1 text-xs text-fg"
                value={String(controls[option.key])}
                onChange={(event) => setControls((current) => ({
                  ...current,
                  [option.key]: option.key === "reviewSeconds" ? Number(event.target.value) : event.target.value,
                }))}
              >
                {option.values.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
          ))}
        </div>
      </details>
    </UsersAccessAdapterProvider>
  );
}

function UnavailableLabel() {
  return (
    <p className="zero-panel fixed bottom-3 left-3 z-40 max-w-[min(92vw,20rem)] rounded-xl bg-elevated p-3 text-xs text-muted shadow-soft" data-preview-label>
      <span className="font-medium text-fg">Source preview · unavailable state</span><br />
      Production adapter: what this build shows today. No live API; installed zeroOS is not used.
    </p>
  );
}

type PreviewServerState = { runtime: string; writer: string; signedIn: string[]; failNextWrite: boolean; subcontexts: { content: boolean; admin: boolean }; log: string[] };

/** Identity mode: same-origin controls of the disposable preview server, never production. */
function IdentityPreview() {
  const [probe, setProbe] = useState("");
  const [server, setServer] = useState<PreviewServerState | null>(null);
  const [generation, setGeneration] = useState(0);
  const refresh = React.useCallback(async () => {
    try { setServer(await (await fetch("/__preview/state")).json() as PreviewServerState); } catch { setServer(null); }
  }, []);
  React.useEffect(() => { void refresh(); }, [refresh]);
  const act = async (path: string, body: unknown = {}) => {
    await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    await refresh();
    setGeneration((value) => value + 1);
  };
  const probeRoute = async (path: string, body: unknown) => {
    const response = await fetch(`http://127.0.0.1:8787${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json(); setProbe(`${response.status}: ${data.text ?? data.message ?? data.error?.message}`); await refresh();
  };
  return (
    <>
      <OpenUsersAccess />
      <AppShell key={generation} />
      <details open className="zero-panel fixed bottom-3 left-3 z-40 max-w-[min(92vw,22rem)] rounded-xl bg-elevated p-3 text-xs text-muted shadow-soft" data-preview-tray>
        <summary className="cursor-pointer font-medium text-warn">Identity preview · disposable data</summary>
        <p className="mt-2">One Mac admin session on disposable data. Chat replies and exact-operation confirmation are synthetic. No model, native authentication or real accounts. Use sample text only.</p>
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <button type="button" className="zero-field rounded-sm border border-border px-2 py-1 text-fg" onClick={() => void act("/__preview/restart", { mode: "clean" })}>Restart · clean</button>
          <button type="button" className="zero-field rounded-sm border border-border px-2 py-1 text-fg" onClick={() => void act("/__preview/restart", { mode: "crash" })}>Restart · crash</button>
          <button type="button" className="zero-field rounded-sm border border-border px-2 py-1 text-fg" onClick={() => void act("/__preview/fail-next-write")}>Fail next write</button>
          <button type="button" className="zero-field rounded-sm border border-border px-2 py-1 text-fg" onClick={() => void act("/__preview/sign-in")}>Synthetic host entry</button>
          <button type="button" className="zero-field rounded-sm border border-border px-2 py-1 text-fg" onClick={() => void act("/__preview/refuse-confirmation")}>Refuse next proof</button>
          <button type="button" className="zero-field rounded-sm border border-border px-2 py-1 text-fg" onClick={() => void act("/__preview/revoke-admin")}>Revoke Admin</button>
          <button type="button" className="zero-field rounded-sm border border-border px-2 py-1 text-fg" onClick={() => void act("/__preview/suspend-host")}>Suspend host</button>
          <button type="button" className="zero-field rounded-sm border border-border px-2 py-1 text-fg" onClick={() => void probeRoute("/ai-runtime/chat", { syntheticProbe: true })}>Test synthetic Chat</button>
          <button type="button" className="zero-field rounded-sm border border-border px-2 py-1 text-fg" onClick={() => void probeRoute("/lifecycle/stop", {})}>Test safety Stop</button>
        </div>
        <p className="mt-2" role="status">{probe}</p>
        {server && (
          <div className="mt-2 space-y-0.5">
            <p>Runtime <span className="text-fg">{server.runtime}</span> · writer <span className="text-fg">{server.writer}</span> · signed in <span className="text-fg">{server.signedIn.join(", ") || "none"}</span></p>
            <p>Content {server.subcontexts.content ? "available" : "held / ended"} · Admin {server.subcontexts.admin ? "available" : "ended"}</p>
            {server.log.slice(-4).map((line) => <p key={line} className="truncate" title={line}>{line}</p>)}
          </div>
        )}
      </details>
    </>
  );
}

// Opens Users & Access once the synthetic Supervisor is ready (a fresh start first opens a new chat).
function OpenUsersAccess() {
  React.useEffect(() => {
    let timer = 0;
    const open = () => {
      if (window.innerWidth >= 1024) useZeroOS.getState().setAccess("admin");
      useZeroOS.setState({ nav: "users" });
    };
    const unsubscribe = useZeroOS.subscribe((state) => {
      if (state.hydrated && state.lifecycle === "ready" && !timer) { timer = window.setTimeout(open, 400); unsubscribe(); }
    });
    const state = useZeroOS.getState();
    if (state.hydrated && state.lifecycle === "ready") { timer = window.setTimeout(open, 400); unsubscribe(); }
    return () => { unsubscribe(); window.clearTimeout(timer); };
  }, []);
  return null;
}

const app = mode === "identity" ? <IdentityPreview />
  : mode === "unavailable"
  ? <><OpenUsersAccess /><AppShell /><UnavailableLabel /></>
  : <SyntheticPreview><OpenUsersAccess /><AppShell /></SyntheticPreview>;

createRoot(document.getElementById("app")!).render(<React.StrictMode>{app}</React.StrictMode>);
