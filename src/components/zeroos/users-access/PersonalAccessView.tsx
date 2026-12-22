import { useCallback, useEffect, useState } from "react";
import { Laptop, LogOut, Monitor, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AccessOperation, AccessSession, OperationOutcome, SessionState, StatusTone } from "@/lib/zeroos/usersAccess";
import type { SessionsResult } from "@/lib/zeroos/usersAccessApi";
import { clearBioVaultBrowserCopiesAtSignOut } from "@/lib/zeroos/bioVaultBrowserCopy";
import { Panel } from "../primitives";
import { AccessOperationDialog } from "./AccessOperationDialog";
import { Disclosure, Notice, ToneBadge, useUsersAccessAdapter } from "./shared";

const SESSION_STATE: Record<SessionState, { label: string; tone: StatusTone }> = {
  active: { label: "Active", tone: "ready" },
  expired: { label: "Ended · limit reached", tone: "default" },
  revoked: { label: "Revoked", tone: "default" },
  "sign-out-unconfirmed": { label: "Sign-out unconfirmed", tone: "warn" },
};

function sessionIcon(session: AccessSession) {
  const text = session.description.toLowerCase();
  if (/iphone|phone/.test(text)) return Smartphone;
  if (/macbook|laptop/.test(text)) return Laptop;
  return Monitor;
}

export function SessionList({ result, onRevoke }: { result: SessionsResult | null; onRevoke?: (sessionId: string) => void }) {
  if (result === null) return <p role="status" className="text-sm text-muted">Loading sessions…</p>;
  if (result.status === "unavailable") return <Notice live title="Sessions unavailable">{result.reason}</Notice>;
  if (result.sessions.length === 0) return <p className="text-sm text-muted">No sessions.</p>;
  return (
    <ul className="divide-y divide-border" aria-label="Sessions">
      {result.sessions.map((session) => {
        const Icon = sessionIcon(session);
        const state = SESSION_STATE[session.state];
        return (
          <li key={session.id} className="flex flex-wrap items-center gap-3 py-2.5">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-panel text-muted" aria-hidden="true"><Icon className="size-4" /></span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{session.description}</p>
              <p className="text-xs text-subtle">
                {session.audience === "private-personal" ? "Private personal" : "This Mac"} · {session.lastActivity}
              </p>
              {session.sharedWithHomeScreenCopy ? (
                <p className="mt-1 text-xs text-muted">One server session: the home-screen app copied from the browser uses the same sign-in.</p>
              ) : null}
            </div>
            <ToneBadge tone={state.tone}>{state.label}</ToneBadge>
            {onRevoke && session.state === "active" ? (
              <Button size="sm" variant="outline" onClick={() => onRevoke(session.id)}>Revoke</Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** The signed-in person's own sessions. Reusable on the phone and the Mac. */
export function PersonalAccessView({ embedded = false }: { embedded?: boolean }) {
  // Inside Settings the surrounding panel already frames the section.
  const Frame = embedded ? "div" : Panel;
  const adapter = useUsersAccessAdapter();
  const [result, setResult] = useState<SessionsResult | null>(null);
  const [reload, setReload] = useState(0);
  const [operation, setOperation] = useState<AccessOperation | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    adapter.loadSessions({ own: true }, controller.signal).then(
      (next) => { if (!controller.signal.aborted) setResult(next); },
      () => { if (!controller.signal.aborted) setResult({ status: "unavailable", reason: "zeroOS could not be reached. No sessions are shown." }); },
    );
    return () => controller.abort();
  }, [adapter, reload]);

  const settled = useCallback((outcome: OperationOutcome) => {
    // A confirmed sign-out takes the BioVault browser copies with it, unless one holds data only this browser has (REVIEW2 L5).
    if (outcome.status === "confirmed" && (operation?.kind === "sign-out" || operation?.kind === "sign-out-everywhere")) clearBioVaultBrowserCopiesAtSignOut();
    if (outcome.status !== "unavailable") setReload((value) => value + 1);
  }, [operation]);
  const ready = result?.status === "ready";

  return (
    <Frame className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p id="personal-sessions-title" tabIndex={-1} className="font-medium outline-none">Sessions &amp; security</p>
          <p className="text-sm text-muted">Where you are signed in. Limits are set by zeroOS, not by this device.</p>
        </div>
      </div>
      <div className="mt-4"><SessionList result={result} onRevoke={(sessionId) => setOperation({ kind: "revoke-session", sessionId })} /></div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" disabled={!ready} onClick={() => setOperation({ kind: "sign-out" })}>
          <LogOut className="size-4" />Sign out
        </Button>
        <Button size="sm" variant="outline" disabled={!ready} onClick={() => setOperation({ kind: "sign-out-everywhere" })}>Sign out everywhere</Button>
      </div>
      <p className="mt-2 text-xs text-subtle">Sign out everywhere ends every browser session for this account.</p>
      <Disclosure className="mt-4" summary="What signing out does and doesn't do">
        <p>Closing a tab or the browser is not a sign-out; the session can stay valid until its limit.</p>
        <p>Signing out does not erase what this device already displayed, downloaded or cached.</p>
        <p>A passkey proves your account, not that this device is free of malware or employer monitoring.</p>
        <p>If zeroOS can't be reached, a sign-out is reported as not confirmed, never as done.</p>
      </Disclosure>
      <AccessOperationDialog operation={operation} fallbackFocusId="personal-sessions-title" onClose={() => { setOperation(null); setReload((value) => value + 1); }} onSettled={settled} />
    </Frame>
  );
}
