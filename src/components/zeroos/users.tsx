"use client";

import { useEffect, useState } from "react";
import { Shield } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { getPermissionStatus, type PermissionStatus } from "@/lib/zeroos/permissionsApi";
import { getSessionStatus, type SessionStatus } from "@/lib/zeroos/sessionStatusApi";
import { Panel, Row, STANDARD_PAGE_INNER, STANDARD_PAGE_OUTER } from "./primitives";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PersonalAccessView } from "./users-access/PersonalAccessView";
import { UsersAccessWorkspace } from "./users-access/UsersAccessWorkspace";

function useAccessStatus() {
  const [permission, setPermission] = useState<PermissionStatus | null>(null);
  const [session, setSession] = useState<SessionStatus | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    const poll = async () => {
      const [permissionResult, sessionResult] = await Promise.allSettled([
        getPermissionStatus(controller.signal),
        getSessionStatus(controller.signal),
      ]);
      if (!controller.signal.aborted) {
        setPermission(permissionResult.status === "fulfilled" ? permissionResult.value : null);
        setSession(sessionResult.status === "fulfilled" ? sessionResult.value : null);
        setChecked(true);
        timer = window.setTimeout(poll, 5_000);
      }
    };
    void poll();
    return () => {
      controller.abort();
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  return { permission, session, checked };
}

function AccessStatusRows({ permission, session }: { permission: PermissionStatus | null; session: SessionStatus | null }) {
  const activeGrants = permission?.grants.filter((grant) => !grant.revokedAt).length;
  const roles = permission?.roles.join(" · ") ?? "—";

  return (
    <>
      <Row label="Current principal" value={permission ? "Mac admin" : "—"} />
      <Row label="Mac admin roles" value={roles} />
      <Row label="UI ↔ API session" value={session?.authenticated ? "Authenticated" : "Unavailable"} tone={session?.authenticated ? "ready" : "muted"} />
      <Row label="Permission Engine" value={permission ? "Enabled · default deny" : "Unavailable"} tone={permission ? "ready" : "muted"} />
      <Row label="Active project grants" value={activeGrants == null ? "—" : `${activeGrants}`} />
    </>
  );
}

function AccessStatusPanel({ title = "Access status" }: { title?: string }) {
  const { permission, session } = useAccessStatus();

  return (
    <Panel>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Shield className="size-4 text-accent" />
          <p className="font-medium">{title}</p>
        </div>
        <Badge variant={session?.authenticated && permission ? "ready" : "default"}>
          {session?.authenticated && permission ? "Active" : "Unavailable"}
        </Badge>
      </div>
      <p className="mt-3 text-sm text-muted">
        This Mac browser uses the Mac admin session. Browser account state is not treated as a system identity.
      </p>
      <div className="mt-4">
        <AccessStatusRows permission={permission} session={session} />
      </div>
    </Panel>
  );
}

export function UsersAccessView() {
  return (
    <div className={STANDARD_PAGE_OUTER}>
      <div className={STANDARD_PAGE_INNER}>
        <UsersAccessWorkspace />
      </div>
    </div>
  );
}

/** Settings → Access: local access status and the person's own sessions on this desktop. */
export function OwnAccessView() {
  return (
    <Tabs defaultValue="status">
      <TabsList aria-label="Access sections" className="mb-4">
        <TabsTrigger value="status">Access</TabsTrigger>
        <TabsTrigger value="sessions">Sessions</TabsTrigger>
      </TabsList>
      <TabsContent value="status">
        <div className="space-y-4">
          <AccessStatusPanel />
        </div>
      </TabsContent>
      <TabsContent value="sessions"><PersonalAccessView embedded /></TabsContent>
    </Tabs>
  );
}
