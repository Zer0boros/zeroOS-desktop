"use client";

import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useZeroOS } from "@/lib/zeroos/store";
import { Mark } from "./Mark";

export function LockoutScreen() {
  const settings = useZeroOS((s) => s.settings);
  const start = useZeroOS((s) => s.start);
  const lifecycle = useZeroOS((s) => s.lifecycle);

  return (
    <div className="zero-lifecycle relative flex min-h-dvh items-center justify-center bg-bg px-6">
      <div className="zero-panel w-full max-w-md rounded-2xl bg-elevated p-6 text-center sm:p-8">
        <Mark className="zero-lifecycle-mark mx-auto mb-6 size-16" />
        <h1 className="text-2xl font-semibold tracking-tight">
          {lifecycle === "recovery" ? "zeroOS is checking itself." : "zeroOS is temporarily unavailable."}
        </h1>
        <p className="mt-2 text-sm text-muted">Please contact the administrator.</p>
        <div className="mt-6 flex items-start gap-3 rounded-lg bg-panel px-4 py-3 text-left text-sm text-muted">
          <Lock className="mt-0.5 size-4 shrink-0" />
          <span>Your files and conversations are safe on this Mac. Nothing has been sent anywhere.</span>
        </div>
        <p className="mt-6 text-xs text-subtle">
          Signed in as {settings.displayName}
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <Button variant="secondary" onClick={start}>
            Try again
          </Button>
        </div>
        <p className="mt-6 text-[11px] text-subtle">
          zeroOS · Private local AI · If this persists, your admin has the details.
        </p>
      </div>
    </div>
  );
}
