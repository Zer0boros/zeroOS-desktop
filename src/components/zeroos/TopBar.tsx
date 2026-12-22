"use client";
import {TopBarFrame} from './presentation/Shell';

import { Moon, Power, Sun } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useZeroOS } from "@/lib/zeroos/store";
import { presentationAccess } from "@/lib/zeroos/nav";
import { lifecycleLabel, lifecycleVariant } from "@/lib/zeroos/lifecycle";
import { useShutdownHold } from "./useShutdownHold";
import { StatusDot } from "./primitives";

export function TopBar({ onMenu, accessRecovery = false }: { onMenu: () => void; accessRecovery?: boolean }) {
  const lifecycle = useZeroOS((s) => s.lifecycle);
  // Administration presentation: the local Mac seat, or the stored value when unknown.
  const access = useZeroOS((s) => presentationAccess(s.access, s.localSeat));
  const imageAvailable = useZeroOS((s) => s.imageAvailable);
  const beginStop = useZeroOS((s) => s.beginStop);
  const activeTask = useZeroOS((s) => s.activeTask);
  const theme = useZeroOS((s) => s.theme);
  const setTheme = useZeroOS((s) => s.setTheme);
  const nav = useZeroOS((s) => s.nav);

  const shutdownHold = useShutdownHold((accessRecovery || ((lifecycle === "ready" || lifecycle === "active") && access === "admin")) && nav !== "power", beginStop);

  return (
    <TopBarFrame onMenu={onMenu}>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge variant={lifecycleVariant(lifecycle)} className="max-w-full truncate">
            <StatusDot life={lifecycle} />
            zeroOS {accessRecovery ? "· access recovery" : lifecycleLabel(lifecycle)}
            {lifecycle === "active" && activeTask ? ` · ${activeTask.progress}%` : null}
          </Badge>
          {imageAvailable === false && (lifecycle === "ready" || lifecycle === "active") ? (
            <span className="hidden truncate text-xs text-warn sm:inline">Image Generation unavailable</span>
          ) : null}
        </div>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        className="zero-theme-swap"
        data-mode={theme}
        aria-label={theme === "light" ? "Switch to dark" : "Switch to light"}
        onClick={() => setTheme(theme === "light" ? "dark" : "light")}
      >
        <span className="zero-theme-glyph zero-theme-sun" aria-hidden="true"><Sun className="size-4" /></span>
        <span className="zero-theme-glyph zero-theme-moon" aria-hidden="true"><Moon className="size-4" /></span>
      </Button>
      {(accessRecovery || ((lifecycle === "ready" || lifecycle === "active") && access === "admin")) && nav !== "power" ? (
        <>
          <Button variant="outline" size="sm" className="zero-hold hidden sm:inline-flex" {...shutdownHold}>
            <span className="zero-hold-fill" aria-hidden="true" />
            <Power className="size-3.5" />
            <span>Shut down</span>
          </Button>
          <Button variant="outline" size="icon-sm" className="zero-hold sm:hidden" {...shutdownHold}>
            <span className="zero-hold-fill" aria-hidden="true" />
            <Power className="size-3.5" />
          </Button>
        </>
      ) : null}
    </TopBarFrame>
  );
}
