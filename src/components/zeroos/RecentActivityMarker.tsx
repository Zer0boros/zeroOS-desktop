"use client";

import type { ChatRequestOrigin } from "../../../shared/contracts/chatRequest";
import { ownedStopOrigin } from "./OwnerStopControl";

/** Recents follows the same owned, cancellable request view as Stop. */
export function recentRequestActivity(
  view: { active: ChatRequestOrigin | null; stopAvailable: boolean },
  access: ChatRequestOrigin["access"],
  conversationId: string,
): boolean {
  return Boolean(view.stopAvailable && ownedStopOrigin(view.active, access, conversationId));
}

export function RecentActivityMarker({ active }: { active: boolean }) {
  if (!active) return null;
  return <span role="img" aria-label="AI request active" title="AI request active"
    className="ml-2 size-1.5 shrink-0 rounded-full bg-accent" />;
}
