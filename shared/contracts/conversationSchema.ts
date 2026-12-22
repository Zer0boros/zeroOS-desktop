/** Conversation workspace schema versions the server can write (server/conversations.ts
 * cleanWorkspace/preserveCompletion) and accept (parseStoredWorkspace). Every client reader
 * accepts exactly this list; client/conversationSchemaContract.test.ts keeps both sides equal. */
export const CONVERSATION_SCHEMA_VERSIONS = [1, 2, 3, 4, 5, 6, 7] as const;
export type ConversationSchemaVersion = typeof CONVERSATION_SCHEMA_VERSIONS[number];
export function isConversationSchemaVersion(value: unknown): value is ConversationSchemaVersion {
  return (CONVERSATION_SCHEMA_VERSIONS as readonly unknown[]).includes(value);
}
