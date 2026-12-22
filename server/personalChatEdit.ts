import type {ConversationWorkspace, StoredConversation, StoredMessage} from './conversations.js';

function invalid(): never { throw Error('Invalid Personal chat edit.'); }

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}

function keys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some(key => !allowed.includes(key))) invalid();
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : invalid();
}

// The owner supplies a detached snapshot after comparing expectedRevision under the partition lock.
export function applyPersonalChatEdit(workspace: ConversationWorkspace, body: Record<string, unknown>) {
  keys(body, ['access', 'expectedRevision', 'conversationId', 'edit']);
  if (body.access !== 'user') return invalid();
  const id = text(body.conversationId);
  const edit = object(body.edit);
  const rows = workspace.conversations;
  let chat = rows.find(row => row.id === id);
  let currentId = id;
  const now = Date.now();
  switch (edit.kind) {
    case 'rename':
      keys(edit, ['kind', 'title']);
      if (!chat) return invalid();
      chat.title = text(edit.title);
      chat.updatedAt = now;
      break;
    case 'pin':
      keys(edit, ['kind', 'pinned']);
      if (!chat || chat.projectId || typeof edit.pinned !== 'boolean') return invalid();
      chat.pinned = edit.pinned;
      currentId = workspace.currentId;
      break;
    case 'append':
    case 'note': {
      const isNote = edit.kind === 'note';
      keys(edit, ['kind', 'messageId', 'text', 'title', 'draft']);
      const content = text(edit.text);
      const messageId = text(edit.messageId);
      if (!messageId || messageId.length > 200 || (!isNote && !content.trim())) return invalid();
      const message: StoredMessage = {id: messageId, role: 'user', content, createdAt: now};
      if (Object.hasOwn(edit, 'draft')) {
        if (chat || id.startsWith('created_') || !content.trim()) return invalid();
        const draft = object(edit.draft);
        keys(draft, ['createdAt', 'projectId']);
        if (typeof draft.createdAt !== 'number' || !Number.isFinite(draft.createdAt) ||
            (draft.projectId !== null && (typeof draft.projectId !== 'string' || !draft.projectId))) return invalid();
        const fresh: StoredConversation = {id, createdAt: draft.createdAt, updatedAt: now, title: '', experience: 'zeroos', messages: []};
        if (typeof draft.projectId === 'string') fresh.projectId = draft.projectId;
        rows.unshift(fresh);
        chat = fresh;
      }
      if (!chat || chat.messages.some(m => m.id === messageId)) return invalid();
      if (isNote && (chat.messages.length > 1 || chat.messages.some(m => m.role !== 'user'))) return invalid();
      const title = text(edit.title);
      if (isNote || !chat.title || !chat.messages.length) chat.title = title;
      chat.updatedAt = now;
      if (isNote) chat.messages = content ? [message] : [];
      else chat.messages.push(message);
      break;
    }
    default: return invalid();
  }
  return {conversations:rows, currentId};
}

/** P3 `/context` value of `narrowAppendResponse`. A phone sends `response: 'turn'` only when it reads this value. */
export const NARROW_APPEND_RESPONSE = 1;

// Splits the opt-in reply key from an edit body. Without the key the body is returned untouched (full workspace reply).
// With it, only the exact value 'turn' beside an append edit is accepted; any other mode is refused before the owner runs.
export function appendResponseRequest(body: Record<string, unknown>) {
  if (!Object.hasOwn(body, 'response')) return {edit: body, turn: false};
  const {response, ...edit} = body;
  if (response !== 'turn' || object(edit.edit).kind !== 'append') return invalid();
  return {edit, turn: true};
}

// The narrow reply is cut from the workspace the owner returned after its committed write, never from another read or
// from the request: the edited conversation as stored, the committed revision and the current chat.
export function appendTurnView(workspace: ConversationWorkspace, edit: Record<string, unknown>) {
  const id = text(edit.conversationId), turn = object(edit.edit);
  const conversation = workspace.conversations.find(row => row.id === id), last = conversation?.messages.at(-1);
  if (!conversation || workspace.currentId !== id || last?.id !== text(turn.messageId) || last.role !== 'user' || last.content !== text(turn.text))
    throw Error('Personal append result unavailable.');
  return {revision: workspace.revision, currentId: workspace.currentId, conversation};
}
