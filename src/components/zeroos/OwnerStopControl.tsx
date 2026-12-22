"use client";

import { Button } from "@/components/ui/button";
import type { ChatRequestOrigin } from "../../../shared/contracts/chatRequest";

export function ownedStopOrigin(origin: ChatRequestOrigin | null, access: ChatRequestOrigin['access'], conversationId?: string): ChatRequestOrigin | null {
  return origin && origin.access === access && origin.conversationId === conversationId
    && ['chat', 'reasoning', 'vision', 'image'].includes(origin.mode) ? origin : null;
}

export function OwnerStopControl({ stopping, onStop }: { stopping: boolean; onStop: () => void }) {
  return <Button type="button" size="icon-sm" variant="secondary" className="zero-chat-send-state shrink-0" disabled={stopping}
    data-send-state={stopping ? "stopping" : "working"}
    onClick={onStop} aria-label={stopping ? "Stopping…" : "Stop"}>
    <span className="zero-chat-stop-glyph" aria-hidden="true" />
    <span className="sr-only">{stopping ? "Stopping…" : "Stop"}</span>
  </Button>;
}
