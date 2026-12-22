"use client";

import { useEffect, useState } from "react";
import {
  RefreshCw,
  Shield
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { getPermissionStatus, revokeProject, type PermissionStatus } from "@/lib/zeroos/permissionsApi";
import { PageHeader, Panel, Meta, Row } from "../primitives";

export function PermissionsView() {
  const [status, setStatus] = useState<PermissionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = async () => {
    setLoading(true);
    try {
      setStatus(await getPermissionStatus());
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Permission service unavailable");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const grants = status?.grants ?? [];
  const activeGrants = grants.filter((grant) => !grant.revokedAt);

  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 md:p-7">
      <PageHeader
        kicker="Access control"
        title="Permissions"
        hint="A readable boundary around what processes can see and change on this machine."
        actions={
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
            Refresh
          </Button>
        }
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Panel>
          <Meta>Active grants</Meta>
          <p className="mt-2 text-3xl font-semibold">{status ? activeGrants.length : "—"}</p>
          <p className="mt-1 text-xs text-muted">Supervisor records</p>
        </Panel>
        <Panel>
          <Meta>Pending requests</Meta>
          <p className="mt-2 text-3xl font-semibold">—</p>
          <p className="mt-1 text-xs text-muted">No request queue</p>
        </Panel>
        <Panel>
          <Meta>Blocked this week</Meta>
          <p className="mt-2 text-3xl font-semibold">—</p>
          <p className="mt-1 text-xs text-muted">No durable counter</p>
        </Panel>
      </div>
      <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
        <Panel>
          <p className="font-medium">Project approvals</p>
          <p className="text-xs text-muted">Supervisor-owned grants. Nothing is granted implicitly.</p>
          {error ? <p className="mt-3 text-sm text-fail">{error}</p> : null}
          <div className="mt-4 space-y-3">
            {loading && !status ? <p className="text-sm text-muted">Loading Supervisor policy…</p> : null}
            {!loading && !error && grants.length === 0 ? <p className="text-sm text-muted">No project approvals on file.</p> : null}
            {grants.map((grant) => (
              <div key={grant.projectId} className="rounded-lg bg-panel p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{grant.projectId}</p>
                    <p className="mt-1 break-all font-mono text-xs text-subtle">{grant.path}</p>
                  </div>
                  <Badge variant={grant.revokedAt ? "fail" : "ready"}>{grant.revokedAt ? "revoked" : "active"}</Badge>
                </div>
                <p className="mt-2 text-sm text-muted">Allowed roots: {grant.allowedRoots.join(", ")}</p>
                <div className="mt-3 flex items-center justify-between gap-2">
                  <span className="text-xs text-subtle">Granted {new Date(grant.grantedAt).toLocaleString("en-GB")}</span>
                  {!grant.revokedAt ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={async () => {
                        try {
                          const revoked = await revokeProject(grant.projectId);
                          setStatus((current) => current ? { ...current, grants: current.grants.map((item) => item.projectId === revoked.projectId ? revoked : item) } : current);
                          toast.success("Project approval revoked.");
                        } catch (cause) {
                          toast.error(cause instanceof Error ? cause.message : "Could not revoke project approval.");
                        }
                      }}
                    >
                      Revoke
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </Panel>
        <Panel>
          <div className="mb-3 flex items-center gap-2">
            <Shield className="size-4 text-accent" />
          <p className="font-medium">Default posture</p>
          </div>
          <p className="text-sm text-muted">
            {status ? "Mac admin policy is loaded from the Supervisor." : "Loading Supervisor policy…"} Writes, shell, and new paths always ask first.
          </p>
          <Row label="Read local context" value="Allowed" tone="ready" />
          <Row label="Write files" value="Ask first" tone="warn" />
          <Row label="Run commands" value="Ask first" tone="warn" />
          <Row label="Network access" value="Blocked" tone="fail" />
        </Panel>
      </div>
    </div>
  );
}
