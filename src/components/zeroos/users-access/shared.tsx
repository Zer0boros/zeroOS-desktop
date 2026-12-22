import { createContext, useContext, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, CircleSlash, Info, ShieldAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { StatusTone } from "@/lib/zeroos/usersAccess";
import { productionUsersAccessAdapter, type UsersAccessAdapter } from "@/lib/zeroos/usersAccessApi";

// Production never provides another adapter; only the excluded preview entry does.
const AdapterContext = createContext<UsersAccessAdapter>(productionUsersAccessAdapter);

export function UsersAccessAdapterProvider({ adapter, children }: { adapter: UsersAccessAdapter; children: ReactNode }) {
  return <AdapterContext.Provider value={adapter}>{children}</AdapterContext.Provider>;
}

export function useUsersAccessAdapter() {
  return useContext(AdapterContext);
}

export function ToneBadge({ tone, children, className }: { tone: StatusTone; children: ReactNode; className?: string }) {
  return <Badge variant={tone} className={cn("whitespace-nowrap", className)}>{children}</Badge>;
}

const NOTICE_TONE: Record<StatusTone, { box: string; icon: typeof Info }> = {
  ready: { box: "bg-ready/10 text-ready", icon: CheckCircle2 },
  warn: { box: "bg-warn/10 text-warn", icon: AlertTriangle },
  fail: { box: "bg-fail/10 text-fail", icon: CircleSlash },
  recovery: { box: "bg-recovery/10 text-recovery", icon: ShieldAlert },
  default: { box: "bg-panel text-muted", icon: Info },
};

/** Explanatory text is static. Opt into polite status for changed results; urgent warnings keep alert. */
export function Notice({ tone = "default", title, children, className, alert, live }: {
  tone?: StatusTone; title: ReactNode; children?: ReactNode; className?: string; alert?: boolean; live?: boolean;
}) {
  const { box, icon: Icon } = NOTICE_TONE[tone];
  return (
    <div data-access-notice="" role={alert ? "alert" : live ? "status" : undefined} className={cn("flex gap-2.5 rounded-lg px-3 py-2.5 text-sm", box, className)}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        {children ? <div className="mt-0.5 text-muted">{children}</div> : null}
      </div>
    </div>
  );
}

/** Progressive disclosure for architecture detail; genuine warnings stay outside it. */
export function Disclosure({ summary, children, className }: { summary: ReactNode; children: ReactNode; className?: string }) {
  return (
    <details className={cn("group rounded-lg border border-border px-3 py-2.5 text-sm", className)}>
      <summary className="cursor-pointer text-sm font-medium text-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring/60">{summary}</summary>
      <div className="mt-2 space-y-1.5 text-muted">{children}</div>
    </details>
  );
}
