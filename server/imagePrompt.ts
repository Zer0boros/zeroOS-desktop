export const IMAGE_PROMPT_MAX_CODE_UNITS = 20_000;

const FORBIDDEN_IMAGE_PROMPT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;

/**
 * Return the exact prompt when it is safe for both Image generation and
 * durable asset metadata. HT, LF, and CR are the only accepted controls.
 */
export function validatedImagePrompt(value: unknown): string | null {
  if (typeof value !== "string"
    || value.length === 0
    || value.length > IMAGE_PROMPT_MAX_CODE_UNITS
    || !/\S/u.test(value)
    || FORBIDDEN_IMAGE_PROMPT_CONTROL.test(value)) {
    return null;
  }
  return value;
}


type ImageContextMessage = Readonly<{
  role: string; content: string; capability?: string; assetId?: string; error?: string;
}>;

/** Canonical wording only: successful adjacent image turns, never assistant prose
 * or image bytes. This supplies text context, not reference-image conditioning.
 * A non-image/unfinished turn ends the chain. Never silently truncate the subject.
 */
export function imageConversationPrompt(messages: readonly ImageContextMessage[]): string | null {
  const current = messages.at(-1);
  if (current?.role !== 'user' || validatedImagePrompt(current.content) === null) return null;
  const previous: string[] = [];
  for (let i = messages.length - 2; i >= 1; i -= 2) {
    const result = messages[i], question = messages[i - 1];
    if (result.role !== 'assistant' || result.capability !== 'image' || !result.assetId
      || result.error || question.role !== 'user') break;
    if (validatedImagePrompt(question.content) === null) return null;
    previous.unshift(question.content);
  }
  if (!previous.length) return current.content;
  return validatedImagePrompt(`Previous image requests (oldest first):\n${previous.map((text, i) => `${i + 1}. ${text}`).join('\n')}\n\nCurrent image request:\n${current.content}`);
}
