/** Existing zeroOS first-message policy. No model request or title service. */
export function titleAfterUserMessage(title: string, messageCount: number, text: string): string {
  return messageCount === 0 || !title ? text.slice(0, 48) : title;
}
