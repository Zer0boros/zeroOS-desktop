"use client";
import {IdentityChip} from './presentation/Shell';

import { useEffect, useState, useSyncExternalStore } from "react";
import { studioAccess, type StudioAccess } from "@/lib/zeroos/studioAccess";
import { useZeroOS } from "@/lib/zeroos/store";

/**
 * Publishes the local Mac seat signal to the store. Administration surfaces open on
 * the seat (see `presentationAccess`); this hook does not switch the persisted content
 * partition there (opening a chat from Recents does, Sidebar openChat).
 * Off the seat, a persisted administration partition still falls back to everyday
 * content as before. Presentation only: host commands keep needing the server's ticket.
 */
export function useLocalMacSeat() {
  // Local mirror keeps this hook's state order unchanged for existing callers.
  const [localSeat, setLocalSeatState] = useState(true);
  const setAccess = useZeroOS((s) => s.setAccess);
  const setLocalSeat = useZeroOS((s) => s.setLocalSeat);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const apply = () => {
      const onMac = mq.matches;
      setLocalSeatState(onMac);
      setLocalSeat(onMac);
      if (!onMac && useZeroOS.getState().access === "admin") {
        setAccess("user");
      }
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [setAccess, setLocalSeat]);

  return localSeat;
}

/**
 * Fix 5 (the Owner t958u/t960u): the chip's second line reflects the server's real admin state
 * (GET /identity/context, subcontexts.admin), not the window width. The seat only says "This Mac".
 */
export function identityChipWhere(localSeat: boolean | null, access: Pick<StudioAccess, "phase" | "admin">): string {
  if (localSeat !== true) return "This device";
  if (access.phase === "checking") return "This Mac · checking administration…";
  if (access.phase === "disabled") return "This Mac · Identity is off";
  if (access.phase === "allowed" && access.admin === true) return "This Mac · administration available";
  if (access.phase === "held") return "This Mac · administration held";
  if (access.phase === "no-session") return "This Mac · not signed in";
  return "This Mac · administration not available";
}

/** Fix 18: the chip name follows the server's identity account. The Mac admin account ("studio") is "Admin". */
export const MAC_ADMIN_ACCOUNT_NAME = "Admin";
export function identityChipName(access: Pick<StudioAccess, "account">, settingsName: string): string {
  return access.account === "studio" ? MAC_ADMIN_ACCOUNT_NAME : settingsName;
}

/** Read-only identity chip. There is no visible account or capability switch. */
export function RoleSwitcher(_props: { compact?: boolean }) {
  const settings = useZeroOS((s) => s.settings);
  const localSeat = useZeroOS((s) => s.localSeat);
  const access = useSyncExternalStore(studioAccess.subscribe, studioAccess.get, studioAccess.get);
  const where = identityChipWhere(localSeat, access);
  const name = identityChipName(access, settings.displayName);

  return <IdentityChip name={name} where={where}/>;
}
