import {EXPERIENCE_FIELDS} from '../../../shared/contracts/conversationExperience';
import {serverIssuedReferenceConflict} from '../../../shared/contracts/serverIssuedReferences';
import type { AccessLevel, ChatMessage, Conversation } from './types';

type ConversationMetadata = Omit<Conversation, 'messages'>;
type Change =
  | { kind: 'new'; conversation: Conversation; beforeId: string | null }
  | { kind: 'edit'; conversationId: string; metadata: ConversationMetadata; baseMessageCount: number;
      baseLastMessageId: string | null; appended: ChatMessage[] }
  | { kind: 'replace'; conversationId: string; conversation: Conversation; baseMessageCount: number;
      baseLastMessageId: string | null }
  | { kind: 'delete'; conversationId: string };
export type SparseRecovery = { format: 'sparse-v2' | 'sparse-v3'; access: AccessLevel; baseRevision: number;
  generation: number; currentId: string; changes: Change[];
  replies?: { requestId: string; conversationId: string; userMessageId: string;
    question: ChatMessage; answer: ChatMessage }[] };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const metadata = ({ messages: _messages, ...rest }: Conversation): ConversationMetadata => rest;
const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const validNumber = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
function validMessage(value: unknown): value is ChatMessage {
  return record(value) && typeof value.id === 'string' && Boolean(value.id)
    && (value.role === 'user' || value.role === 'assistant' || value.role === 'system')
    && typeof value.content === 'string' && typeof value.createdAt === 'number';
}
function validConversation(value: unknown): value is Conversation {
  return record(value) && typeof value.id === 'string' && Boolean(value.id)
    && typeof value.title === 'string' && typeof value.createdAt === 'number'
    && typeof value.updatedAt === 'number' && Array.isArray(value.messages)
    && value.messages.every(validMessage);
}
function validMetadata(value: unknown, id: string): value is ConversationMetadata {
  return record(value) && value.id === id && typeof value.title === 'string'
    && typeof value.createdAt === 'number' && typeof value.updatedAt === 'number'
    && !Object.hasOwn(value, 'messages');
}

export function isSparseRecovery(value: unknown, access: AccessLevel): value is SparseRecovery {
  if (!record(value) || (value.format !== 'sparse-v2' && value.format !== 'sparse-v3') || value.access !== access
    || !validNumber(value.baseRevision) || !validNumber(value.generation)
    || typeof value.currentId !== 'string' || !Array.isArray(value.changes)) return false;
  const ids = new Set<string>();
  if (value.replies !== undefined && (!Array.isArray(value.replies) || !value.replies.every(reply =>
    record(reply) && typeof reply.requestId === 'string' && Boolean(reply.requestId)
    && typeof reply.conversationId === 'string' && Boolean(reply.conversationId)
    && typeof reply.userMessageId === 'string' && Boolean(reply.userMessageId)
    && validMessage(reply.question) && reply.question.role === 'user'
    && reply.question.id === reply.userMessageId
    && validMessage(reply.answer) && reply.answer.role === 'assistant'))) return false;
  return value.changes.every(change => {
    if (!record(change)) return false;
    const id = change.kind === 'new' && validConversation(change.conversation)
      ? change.conversation.id : change.conversationId;
    if (typeof id !== 'string' || !id || ids.has(id)) return false;
    ids.add(id);
    if (change.kind === 'new') return validConversation(change.conversation)
      && (change.beforeId === null || typeof change.beforeId === 'string');
    if (change.kind === 'delete') return true;
    if (change.kind === 'replace') return validConversation(change.conversation)
      && change.conversation.id === id && validNumber(change.baseMessageCount)
      && (change.baseLastMessageId === null || typeof change.baseLastMessageId === 'string');
    return change.kind === 'edit' && validMetadata(change.metadata, id)
      && validNumber(change.baseMessageCount)
      && (change.baseLastMessageId === null || typeof change.baseLastMessageId === 'string')
      && Array.isArray(change.appended) && change.appended.every(validMessage);
  });
}

/** Only changes since the acknowledged workspace enter browser recovery storage. */
export function sparseRecovery(access: AccessLevel, baseline: Conversation[], next: Conversation[],
  baseRevision: number, generation: number, currentId: string, workspaceSchemaVersion = 4): SparseRecovery {
  const before = new Map(baseline.map(c => [c.id, c]));
  const after = new Map(next.map(c => [c.id, c]));
  if (before.size !== baseline.length || after.size !== next.length) throw new Error('Duplicate conversation identity.');
  if(workspaceSchemaVersion>=5){
    for(const prior of baseline){const current=after.get(prior.id);if(!current)continue;
      if(EXPERIENCE_FIELDS.some(key=>!same(prior[key],current[key])))throw new Error('Server-issued organization fields cannot enter browser recovery.');
    }
    for(const current of next)if(!before.has(current.id)&&current.experience!==undefined&&current.experience!=='zeroos')throw new Error('New browser recovery cannot issue an experience.');
    if(serverIssuedReferenceConflict(baseline as unknown as Parameters<typeof serverIssuedReferenceConflict>[0],next as unknown as Parameters<typeof serverIssuedReferenceConflict>[1],['workRef','inputRef']))throw new Error('Server-issued references cannot enter browser recovery.');
  }
  // Existing conversations retain their relative order in the supported UI mutations.
  const existingOrder = next.filter(c => before.has(c.id)).map(c => c.id);
  const expectedOrder = baseline.filter(c => after.has(c.id)).map(c => c.id);
  if (!same(existingOrder, expectedOrder)) throw new Error('Conversation order changed outside supported recovery operations.');
  const changes: Change[] = [];
  for (const [index, conversation] of next.entries()) {
    const prior = before.get(conversation.id);
    if (!prior) {
      changes.push({ kind: 'new', conversation: structuredClone(conversation), beforeId: next[index + 1]?.id ?? null });
      continue;
    }
    const baseMessageCount = prior.messages.length;
    const baseLastMessageId = prior.messages.at(-1)?.id ?? null;
    if (!same(prior.messages, conversation.messages.slice(0, baseMessageCount))) {
      changes.push({ kind: 'replace', conversationId: conversation.id, conversation: structuredClone(conversation),
        baseMessageCount, baseLastMessageId });
      continue;
    }
    const appended = conversation.messages.slice(baseMessageCount);
    if (!same(metadata(prior), metadata(conversation)) || appended.length) {
      changes.push({ kind: 'edit', conversationId: conversation.id, metadata: structuredClone(metadata(conversation)),
        baseMessageCount, baseLastMessageId, appended: structuredClone(appended) });
    }
  }
  for (const conversation of baseline) {
    if (!after.has(conversation.id)) changes.push({ kind: 'delete', conversationId: conversation.id });
  }
  return { format: workspaceSchemaVersion>=5?'sparse-v3':'sparse-v2', access, baseRevision, generation, currentId, changes };
}

/** A projection for the existing owner notice; its messages are changes only. */
export function recoveryProjection(value: SparseRecovery) {
  const conversations = value.changes.flatMap(change => change.kind === 'new' ? [structuredClone(change.conversation)]
      : change.kind === 'replace' ? [structuredClone(change.conversation)]
        : change.kind === 'edit' ? [{ ...structuredClone(change.metadata), messages: structuredClone(change.appended) }]
          : []);
  for (const reply of value.replies ?? []) {
    const conversation = conversations.find(c => c.id === reply.conversationId);
    if (conversation && !conversation.messages.some(message => message.id === reply.answer.id))
      conversation.messages.push(structuredClone(reply.answer));
  }
  return { currentId: value.currentId, baseRevision: value.baseRevision, conversations };
}

/** Never apply a patch against a different canonical access, revision or conversation shape. */
export function materializeRecovery(value: SparseRecovery, access: AccessLevel, revision: number,
  baseline: Conversation[]): Conversation[] | null {
  if (value.access !== access || value.baseRevision !== revision) return null;
  const result = structuredClone(baseline);
  const baseIds = new Set(result.map(c => c.id));
  if (baseIds.size !== result.length) return null;
  for (const change of value.changes) {
    if (change.kind === 'new') {
      if (baseIds.has(change.conversation.id)) return null;
      continue;
    }
    const index = result.findIndex(c => c.id === change.conversationId);
    if (index < 0) return null;
    if (change.kind === 'delete') { result.splice(index, 1); continue; }
    const original = result[index];
    if (original.messages.length !== change.baseMessageCount
      || (original.messages.at(-1)?.id ?? null) !== change.baseLastMessageId) return null;
    if (change.kind === 'replace') result[index] = structuredClone(change.conversation);
    else {
      const seen = new Set(original.messages.map(m => m.id));
      if (change.appended.some(m => seen.has(m.id) || (seen.add(m.id), false))) return null;
      result[index] = { ...structuredClone(change.metadata), messages: [...original.messages, ...structuredClone(change.appended)] };
    }
  }
  for (const change of value.changes.filter(c => c.kind === 'new').reverse()) {
    if (change.kind !== 'new' || result.some(c => c.id === change.conversation.id)) return null;
    const index = change.beforeId === null ? result.length : result.findIndex(c => c.id === change.beforeId);
    if (index < 0) return null;
    result.splice(index, 0, structuredClone(change.conversation));
  }
  for (const reply of value.replies ?? []) {
    const conversation = result.find(c => c.id === reply.conversationId);
    const question = conversation?.messages.find(m => m.id === reply.userMessageId);
    if (!conversation || !same(question, reply.question)) return null;
    const existing = conversation.messages.find(m => m.id === reply.answer.id);
    if (existing) {
      if (!same(existing, reply.answer)) return null;
      continue;
    }
    conversation.messages.push(structuredClone(reply.answer));
  }
  if(serverIssuedReferenceConflict(baseline as unknown as Parameters<typeof serverIssuedReferenceConflict>[0],result as unknown as Parameters<typeof serverIssuedReferenceConflict>[1],['workRef','inputRef']))return null;
  for(const prior of baseline){const next=result.find(c=>c.id===prior.id);if(EXPERIENCE_FIELDS.some(k=>!same(prior[k],next?.[k])))return null;}
  for(const next of result){const prior=baseline.find(c=>c.id===next.id);if(EXPERIENCE_FIELDS.some(k=>!same(prior?.[k],next[k])&&!(!prior&&k==='experience'&&next.experience==='zeroos')))return null;}
  return result;
}
