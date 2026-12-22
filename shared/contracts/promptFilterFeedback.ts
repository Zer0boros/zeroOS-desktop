/** Local prompt settings and metadata-only Bad response reports. */
export const PROMPT_FILTER_BLOCKED = 'PROMPT_FILTER_BLOCKED';
export const PROMPT_FILTER_COPY = 'This request was blocked by this account’s prompt filter.';
export type PromptFilterView = {on: boolean; revision: number; accountRevision: number};

export const BAD_RESPONSE_ENDPOINT = '/feedback/bad-response';
export const HOST_BAD_RESPONSE_ENDPOINT = '/identity/users-access/bad-response';
export type BadResponseInput = {kind: 'image'; imageId: string} | {kind: 'reply'; conversationId: string; messageId: string};
export type BadResponseReceipt = {version: 1; status: 'recorded'; reportId: string};
export type BadResponseView = {reportId: string; kind: BadResponseInput['kind']; reporter: string; at: string};
