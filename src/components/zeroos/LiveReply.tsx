import type { ChatRequestOrigin } from '../../../shared/contracts/chatRequest';
import { MarkdownMessage } from './MarkdownMessage';
import { ChatMessageBody, ChatMessageFrame } from './presentation/Chat';

/** web-stream-1121: the reply while it is being typed. It looks exactly like a finished reply (the same frame, body and
 *  Markdown renderer as a saved assistant message), with no label and no message actions; saving is not shown. When the
 *  reply settles, the saved message takes its place in the same position. Only the visible request's own text shows. */
export function LiveReply({ origin, access, conversationId, text }: {
  origin: ChatRequestOrigin | null; access: string; conversationId?: string; text: string;
}) {
  if (!origin || origin.access !== access || origin.conversationId !== conversationId || !text) return null;
  return <ChatMessageFrame user={false}>
    <ChatMessageBody user={false}>
      <div data-live-reply="">
        <MarkdownMessage content={text} />
      </div>
    </ChatMessageBody>
  </ChatMessageFrame>;
}
