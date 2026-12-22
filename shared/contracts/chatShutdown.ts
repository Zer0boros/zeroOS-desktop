import type { ChatRequestSnapshot } from './chatRequest';

export type ChatShutdownIdentity = Readonly<{ requestId: string; sessionId: string }>;
/** Imagine can publish assets; historical conversational Coding is consequential. */
export function isOrdinaryChatShutdownEligible(request: ChatRequestSnapshot): boolean {
  return ['chat', 'reasoning', 'vision'].includes(request.origin.mode)
    && ['auto', 'chat', 'reasoning', 'vision','research'].includes(request.origin.capability);
}

/** Validate every classification input before choosing any active row. Optional
 * content/result fields are not consumed or returned by this observation parser. */
export function parseChatShutdownObservation(value: unknown): { sessionId: string; requests: Pick<ChatRequestSnapshot, 'origin' | 'status'>[] } {
  const record = (v: unknown): Record<string, unknown> => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Unknown Chat status');
    return v as Record<string, unknown>;
  };
  const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200 && /^[a-zA-Z0-9_-]+$/.test(v);
  const body = record(value);
  if (body.ok !== true || !id(body.sessionId) || !Array.isArray(body.requests)
    || Object.keys(body).some(key => !['ok', 'sessionId', 'requests', 'unknown'].includes(key))
    || (body.unknown !== undefined && body.unknown !== false)) throw new Error('Unknown Chat status');
  const requests = body.requests.map(value => {
    const row = record(value), origin = record(row.origin);
    if (typeof row.status !== 'string' || typeof origin.access !== 'string' || typeof origin.capability !== 'string' || typeof origin.mode !== 'string'
      || !['admitting', 'running', 'completed', 'failed', 'cancelled', 'interrupted', 'save_failed'].includes(String(row.status))
      || Object.keys(origin).length !== 6 || !['id', 'access', 'conversationId', 'userMessageId', 'capability', 'mode'].every(key => Object.hasOwn(origin, key))
      || !id(origin.id) || !id(origin.conversationId) || !id(origin.userMessageId)
      || !['user', 'advanced', 'admin'].includes(String(origin.access))
      || !['auto', 'chat', 'reasoning', 'coding', 'vision', 'image', 'research'].includes(String(origin.capability))
      || !['chat', 'reasoning', 'vision', 'image'].includes(String(origin.mode))) throw new Error('Unknown Chat status');
    if ((origin.mode === 'vision' && origin.capability !== 'vision') || (origin.mode === 'image' && origin.capability !== 'image')
      || (origin.mode === 'reasoning' && !['reasoning','coding'].includes(origin.capability))
      || (origin.mode === 'chat' && !['auto','chat','coding','research'].includes(origin.capability))) throw new Error('Unknown Chat status');
    return { origin: origin as ChatRequestSnapshot['origin'], status: row.status as ChatRequestSnapshot['status'] };
  });
  return { sessionId: body.sessionId, requests };
}
