import type { BuildTaskView } from '../../../shared/buildObservation';
import type { ChatRequestOrigin, ChatRequestSnapshot } from '../../../shared/contracts/chatRequest';
import type { ChatMessage, Conversation } from './types';
import { CODEX_COPY } from '../../zer0/chat/codexCopy';

// Match a whole, standalone question. A code question, a second instruction or a
// quoted example must continue through the normal composer.
export function asksAboutRun(text: string, active: boolean): boolean {
  const question = text.trim().toLowerCase().replace(/^(?:hey|hi|hello)(?:[,!]?\s+|,)/, '')
    .replace(/[?!.]+$/, '').replace(/\s+/g, ' ');
  return /^(?:why (?:is|was) (?:this|that|my|the|the last) (?:run|reply|coding task|coding run|response) (?:so slow|slow|taking so long)|why did (?:this|that|my|the|the last) (?:run|reply|coding task|coding run|response) take so long|why (?:is|was) (?:zeroos|zer0) (?:so slow|taking so long))$/.test(question)
    || active && /^(?:why (?:is (?:it|this)|it['’]s) (?:taking so long|so slow)|what(?:’s|'s| is) taking so long|why are you taking so long|why so slow)$/.test(question);
}

export const UNAVAILABLE = 'The latest status for this conversation is unavailable.';
type Chat = Pick<Conversation, 'id' | 'messages'>;
type ChatStatus = {origin: ChatRequestOrigin; phase: 'starting' | 'waiting' | 'running' | 'admitting' | 'stopping' | 'unconfirmed'; waitingReason?: ChatRequestSnapshot['waitingReason']};

function interval(ms: number): string | undefined {
  if (!Number.isFinite(ms) || ms < 0) return;
  if (ms < 1000) return 'under a second';
  if (ms < 60_000) return `${Math.floor(ms / 1000)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.floor(ms / 1000) % 60} s`;
}

export function explainChatRun(chat: Chat | undefined, access: string, observed: ChatStatus | undefined, now = Date.now()): string {
  if (!chat) return 'There is no reply to explain in this chat yet.';
  if (observed) {
    const {origin} = observed;
    // A foreground request can belong to a different open chat or access level.
    if (origin.conversationId !== chat.id || origin.access !== access) return UNAVAILABLE;
    const message = chat.messages.find(m => m.role === 'user' && m.id === origin.userMessageId);
    if (!message || observed.phase === 'unconfirmed') return UNAVAILABLE;
    const elapsed = interval(now - message.createdAt);
    const description = observed.phase === 'waiting' ? (observed.waitingReason === 'memory' ? 'The reply is waiting for memory to free up.' : observed.waitingReason === 'model-busy' ? 'The reply is waiting for the model to become available.' : 'The reply is waiting to start.')
      : observed.phase === 'starting' ? 'The model is starting.'
      : observed.phase === 'stopping' ? 'The stop request is still settling.'
      : observed.phase === 'admitting' ? 'zeroOS is checking whether this reply can start.'
      : 'zeroOS is processing this reply. A specific cause for the delay has not been measured.';
    return elapsed ? `${description} Time since your message: ${elapsed}.` : description;
  }
  const reply = chat.messages.at(-1);
  const question = chat.messages.at(-2);
  if (reply?.role !== 'assistant' || question?.role !== 'user') return 'There is no confirmed reply timing for this chat.';
  const elapsed = interval(reply.createdAt - question.createdAt);
  if (!elapsed) return 'The timing of this reply is unavailable.';
  const engine = verifiedEngine(reply);
  return `Time from your message to the saved reply: ${elapsed}.${engine ? ' The recorded engine was '+engine+'.' : ''} The timing alone does not identify what caused the delay.`;
}

function verifiedEngine(reply: ChatMessage): string | undefined {
  if (reply.provenanceOrigin !== 'server-recorded') return;
  if (reply.runtime === 'mlx-lm' || reply.runtime === 'mlx-vlm') return 'MLX';
  if (reply.runtime === 'omlx') return 'oMLX';
}

export function explainCodingRun(chat: Chat | undefined, access: string, task: BuildTaskView | null | undefined, stale: boolean, now = Date.now()): string {
  if (stale) return UNAVAILABLE;
  if (!chat || !task) return 'There are no measurements for a Coding run in this chat.';
  const draft = task.draft;
  const lastWork = chat.messages.filter(message => message.workRef).at(-1)?.workRef;
  if (!draft || draft.conversationId !== chat.id || draft.access !== access || draft.headId !== task.id ||
      !lastWork || lastWork.draftId !== draft.id) return 'There are no confirmed measurements for this Coding run.';
  const phases: Partial<Record<BuildTaskView['status'], string>> = {
    queued: 'This Coding run is queued.', preparing: 'ZER0 is preparing the run.', generating: 'ZER0 is generating changes.',
    applying: 'ZER0 is applying changes.', testing: 'ZER0 is running checks.', needs_you: 'ZER0 is waiting for an answer.',
  };
  const parts = [task.active ? phases[task.status] ?? 'This Coding run is in progress.' : 'This Coding run is no longer running.'];
  if (task.budget.elapsedUnconfirmed) {
    parts.push('The total run time is unavailable.');
  } else if (task.startedAt !== undefined || task.budget.elapsedMs > 0) {
    const elapsed = interval(task.budget.elapsedMs);
    if (elapsed) parts.push(`Recorded run time: ${elapsed}.`);
  }
  const lastUpdate = interval(now - task.updatedAt);
  if (task.active && lastUpdate) parts.push(`Last recorded task update: ${lastUpdate} ago.`);
  const inference = task.inference;
  if (inference) {
    parts.push(`Last engine reported: ${inference.engine === 'omlx' ? 'oMLX' : 'direct MLX'}.`);
    if (inference.fellBack) parts.push(CODEX_COPY.card.inferenceFallback(inference.fallbackReason));
    const speed = inference.generationTps;
    if (typeof speed === 'number' && Number.isFinite(speed) && speed > 0)
      parts.push(`Last measured output: ${Number(speed.toFixed(1))} tokens/s.`);
  }
  const checkDuration = task.latestRun?.result?.durationMs;
  const duration = checkDuration === undefined ? undefined : interval(checkDuration);
  if (duration) parts.push(`The latest command ran for ${duration}.`);
  if (!inference?.fellBack && task.status !== 'needs_you')
    parts.push('The recorded timings do not establish a specific cause for the delay.');
  return parts.join(' ');
}
