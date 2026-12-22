import type { AccessLevel } from './types';
import type { ChatRequestOrigin } from '../../../shared/contracts/chatRequest';
export type { ChatRequestOrigin } from '../../../shared/contracts/chatRequest';

// No store import: conversation deletion can inspect ownership without a cycle.
const destinations = new Map<string, ChatRequestOrigin>();
const destinationKey = (access: AccessLevel, conversationId: string) => JSON.stringify([access, conversationId]);

export function ownChatDestination(origin: ChatRequestOrigin) {
  destinations.set(destinationKey(origin.access, origin.conversationId), origin);
}
export function releaseChatDestination(origin: ChatRequestOrigin) {
  const key = destinationKey(origin.access, origin.conversationId);
  if (destinations.get(key) === origin) destinations.delete(key);
}
export function isChatDestinationProtected(access: AccessLevel, conversationId: string) {
  return destinations.has(destinationKey(access, conversationId));
}
