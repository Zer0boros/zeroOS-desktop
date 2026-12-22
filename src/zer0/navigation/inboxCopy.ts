/** B12 inbox left-list copy — Design ACCEPT. R-SIMPLECOPY. */
export const INBOX_COPY = {
  /** Section order top→bottom. */
  sections: {
    needsYou: 'Needs you',
    working: 'Working',
    queued: 'Queued',
    ready: 'Ready',
    recent: 'Recent',
  },
  /** One-line catalog/list failure. Never raw server text. */
  error: "Inbox isn't working. Contact your Admin.",
  listLabel: 'Inbox',
} as const;

export type InboxSectionKey = keyof typeof INBOX_COPY.sections;
export const INBOX_SECTION_ORDER: readonly InboxSectionKey[] = [
  'needsYou',
  'working',
  'queued',
  'ready',
  'recent',
] as const;
