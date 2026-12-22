"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { getSupervisorStatus, type SupervisorStatus } from "@/lib/zeroos/lifecycleApi";
import { getPermissionStatus, type PermissionStatus } from "@/lib/zeroos/permissionsApi";
import { getSessionStatus, sessionScopeLabel, type SessionStatus } from "@/lib/zeroos/sessionStatusApi";
import { PageHeader, Panel, Meta, Row } from "../primitives";

export function SecurityView() {
  const [status, setStatus] = useState<PermissionStatus | null>(null);
  const [session, setSession] = useState<SessionStatus | null>(null);
  const [supervisor, setSupervisor] = useState<SupervisorStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const poll = async () => {
      const [permissionResult, sessionResult, supervisorResult] = await Promise.allSettled([
        getPermissionStatus(),
        getSessionStatus(),
        getSupervisorStatus(),
      ]);
      if (!cancelled) {
        setStatus(permissionResult.status === "fulfilled" ? permissionResult.value : null);
        setSession(sessionResult.status === "fulfilled" ? sessionResult.value : null);
        setSupervisor(supervisorResult.status === "fulfilled" ? supervisorResult.value : null);
        timer = window.setTimeout(poll, 5_000);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  const activeGrants = status?.grants.filter((grant) => !grant.revokedAt).length;
  const controlsReady = Boolean(status && session?.authenticated);

  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 md:p-7">
      <PageHeader title="Security" hint="A factual posture summary of the controls currently enforced on this Mac. Credentials are never displayed." />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <div className="flex items-center justify-between gap-3">
            <Meta>Control-plane posture</Meta>
            <Badge variant={controlsReady ? "ready" : "default"}>{controlsReady ? "Protected" : "Unavailable"}</Badge>
          </div>
          <p className="mt-3 text-sm text-muted">
            Supervisor owns system actions outside the AI layer. The assistant cannot self-authorize them.
          </p>
          <Row label="UI ↔ API session" value={session?.authenticated ? "Authenticated · HttpOnly cookie" : "Unavailable"} tone={session?.authenticated ? "ready" : "muted"} />
          <Row label="Session scope" value={sessionScopeLabel(session)} />
          <Row label="Permission Engine" value={status ? "Enabled · default deny" : "Unavailable"} tone={status ? "ready" : "muted"} />
          <Row label="Principal" value={status ? "Mac admin" : "—"} />
          <Row label="Active project grants" value={activeGrants == null ? "—" : `${activeGrants}`} />
          <Row label="Coding network policy" value={status?.policy.network === "denied" ? "Blocked" : status?.policy.network ?? "—"} tone={status?.policy.network === "denied" ? "ready" : "muted"} />
        </Panel>
        <Panel>
          <Meta>Enforced boundaries</Meta>
          <p className="mt-3 text-sm text-muted">
            These controls protect local operations.
          </p>
          <div className="mt-4 space-y-2 text-sm">
            {[
              ["Loopback API", "Host / Origin / Fetch Metadata guarded"],
              ["Mutating routes", "Session-authenticated and JSON checked"],
              ["Authority", "Supervisor authoritative · model cannot self-authorize"],
              ["Tool policy", "Default deny"],
              ["Merge / deploy", "Human Merge Gate · deployment release denied"],
              ["Memory / Knowledge", "Explicit user Memory writes · source provenance"],
              ["Backup", "Verifier-passed local backups"],
            ].map((l) => (
              <div key={l[0]} className="flex items-center justify-between rounded-md bg-panel px-3 py-2 text-sm">
                <span>
                  <span className="font-medium">{l[0]}</span>
                  <span className="text-muted"> · {l[1]}</span>
                </span>
                <Badge variant="ready">Active</Badge>
              </div>
            ))}
          </div>
        </Panel>
        <Panel>
          <Meta>Local runtime</Meta>
          <Row label="Supervisor lifecycle" value={supervisor?.lifecycle ?? "—"} />
          <Row label="Provider" value={supervisor?.runtime.runtime ?? "—"} />
          <Row label="Model sources" value="Fixed local model identifiers" />
          <Row label="Remote code / pickle" value="No remote-code or unsafe-pickle loader" tone="ready" />
          <p className="mt-3 text-sm text-muted">Network shows the saved private connection. Users &amp; Access lists people and approved devices.</p>
        </Panel>
        <Panel>
          <Meta>Planned or unavailable</Meta>
          <div className="mt-3 space-y-2 text-sm">
            <div className="flex items-center justify-between rounded-md bg-panel px-3 py-2">
              <span>YubiKey hardware authentication</span><Badge variant="default">Parked</Badge>
            </div>
          </div>
        </Panel>
      </div>
    </div>
  );
}
