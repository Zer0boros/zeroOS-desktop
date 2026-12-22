import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import * as coding from './codingAgent.js';
import * as conversations from './conversations.js';
import * as permissions from './permissions.js';

type Turn = Awaited<ReturnType<typeof conversations.readConversationCodingTurn>>;

export function asksForPreviousVersion(text: string): boolean {
  const words = text.trim().toLowerCase().replace(/[.!?]$/, '').replace(/\s+/g, ' ');
  const request = words.replace(/^(?:please |can you |could you )/, '');
  return /^(?:undo|revert) (?:your|the) last (?:change|edit)$/.test(request)
    || /^go back one (?:change|version)$/.test(request)
    || /^go back to (?:the previous (?:version|build)|(?:the version )?before your last (?:change|edit))$/.test(request);
}

// This broader match can only explain how to undo. It must never authorize a write.
export function needsVersionClarification(text: string, hasAttachments = false): boolean {
  if (asksForPreviousVersion(text)) return hasAttachments;
  const request = text.trim().toLowerCase().replace(/\s+/g, ' ')
    .replace(/^(?:(?:can|could|would) you )?(?:please,? )?/, '');
  return /^(?:undo|revert) (?:(?:only|just) )?(?:(?:your|the|my) )?last (?:saved )?(?:change|edit)\b/.test(request)
    || /^go back (?:one (?:change|version)|to (?:the previous (?:version|build)|(?:the version )?before your last (?:saved )?(?:change|edit)))\b/.test(request);
}

const NO_CHANGE = 'There is no saved change to go back to in this Coding session.';
const NO_ACCESS = 'This session no longer has access to change those files.';
const UNCONFIRMED = 'I couldn’t verify the version change. Check the saved files and this session’s result.';

export async function goBackInConversation(
  input: conversations.CodingTurnInput, original: Turn, checkCaller?: () => void,
): Promise<string> {
  if (!checkCaller) return 'Open this chat in ZER0 Coding to change its files.';
  return conversations.withCurrentCodingTurn(input, async turn => {
    const check = () => {
      checkCaller();
      coding.assertWorkspaceDataRoot(turn.root);
    };
    check();
    if (!isDeepStrictEqual(turn.root, original.root) || turn.conversation.experience !== 'zer0'
      || turn.conversation.id !== original.conversation.id || !isDeepStrictEqual(turn.user, original.user)
      || !isDeepStrictEqual(turn.conversation.codingProjectRef, original.conversation.codingProjectRef)
      || turn.conversation.messages.at(-1)?.id !== turn.user.id || turn.user.workRef
      || turn.user.attachments?.length || !asksForPreviousVersion(turn.user.content)) return UNCONFIRMED;

    const projectId = turn.conversation.codingProjectRef?.codingProjectId;
    const message = turn.conversation.messages.filter(row => row.role === 'user' && row.workRef).at(-1);
    const ref = message?.workRef;
    if (!projectId || !message || !ref) return NO_CHANGE;
    const grant = permissions.projectAuthoritySignal(projectId);
    const checkVersion = () => { check(); grant.throwIfAborted(); };
    if (!(await permissions.authorizeAtRoot(turn.root.path, 'coding.candidate.merge', projectId)).allowed) return NO_ACCESS;
    const hash = createHash('sha256').update(message.content).digest('hex');
    if (hash !== ref.userTextSha256) return UNCONFIRMED;

    const task = await coding.recordedConversationCodingTask(ref.taskId, projectId, {
      access: input.access, conversationId: input.conversationId, userMessageId: message.id,
      requestId: ref.requestId, userTextSha256: hash,
    }, ref.draftId, ref);
    if (task?.status === 'review_ready' && !task.savedVersion) {
      return 'Your latest change is still a draft. You can review it in this chat.';
    }
    if (task?.status === 'merged' && !task.savedVersion && task.preApplySnapshot && task.binding
      && task.preApplySnapshot.candidateDigest === task.binding.digest) {
      return 'No saved version is available for this imported project. Undo the change in Git instead.';
    }
    if (!task || !task.savedVersion || !task.binding || task.status !== 'merged') {
      return 'I couldn’t find a saved version for your latest Coding request.';
    }
    if (task.undo?.phase === 'undone') return 'That saved change has already been reversed.';
    if (task.undo) return 'There is an earlier version change to resolve. Open this session’s result.';
    checkVersion();
    try {
      const saved = await coding.undoApplyTask(task.id, task.binding.digest, true, checkVersion);
      if (saved.undo?.phase === 'undone' && saved.undo.commit) return 'Your files are back to the version before my last change.';
    } catch (error) {
      if (error instanceof coding.CodingControlRefusal) {
        return 'I couldn’t verify that the folder, saved version and access still match. Your other edits are preserved.';
      }
    }
    return UNCONFIRMED;
  });
}
