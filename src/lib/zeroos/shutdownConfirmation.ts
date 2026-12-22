import { boundedJsonRead } from './boundedJsonRead';
import { isOrdinaryChatShutdownEligible, parseChatShutdownObservation, type ChatShutdownIdentity } from '../../../shared/contracts/chatShutdown';

export function createChatShutdownConfirmation(options: {
  fetch: typeof fetch; eligible(): boolean; confirm(message: string): boolean;
  beginStop(identity: ChatShutdownIdentity | null | undefined): void; failure(error: unknown): void;
}) {
  let flight: Promise<void> | undefined;
  return function confirmShutdown(): Promise<void> {
    if (flight) return flight;
    if (!options.eligible()) return Promise.resolve();
    flight = (async () => {
      let observation: ReturnType<typeof parseChatShutdownObservation>;
      try {
        const { response, body } = await boundedJsonRead<unknown>(
          'http://127.0.0.1:8787/ai-runtime/requests', { credentials: 'include', cache: 'no-store' }, { timeoutMs: 3000 }, 'Chat shutdown observation', options.fetch);
        if (!response.ok) throw new Error('Unknown Chat status');
        observation = parseChatShutdownObservation(body);
      } catch {
        if (!options.eligible() || !options.confirm('Chat status cannot be verified; stop zeroOS anyway? Active work may be interrupted.')) return;
        // undefined uses the existing ordinary safety Stop. null would incorrectly
        // assert a successful observation with no ordinary Chat to cancel.
        if (options.eligible()) options.beginStop(undefined);
        return;
      }
      if (!options.eligible()) return;
      const active = observation.requests.find(row => ['admitting', 'running'].includes(row.status) && isOrdinaryChatShutdownEligible(row));
      if (active && !options.confirm('Stop the response and shut down zeroOS? The unfinished response will be cancelled.')) return;
      if (!options.eligible()) return;
      options.beginStop(active ? { requestId: active.origin.id, sessionId: observation.sessionId } : null);
    })().catch(options.failure).finally(() => { flight = undefined; });
    return flight;
  };
}
