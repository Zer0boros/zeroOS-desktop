import { conversationInExperience, type ConversationExperience } from "../shared/contracts/conversationExperience.js";
import type { ConversationRecallAccess } from "../shared/contracts/recall.js";

/**
 * The Owner t1091u/t1092u: Recall stays inside the asking section. zeroOS Chat (and untagged Legacy) Recall
 * never reads ZER0 coding chats, and ZER0 coding Recall never reads zeroOS chats. Derived Recall indexes are
 * unchanged; only which canonical rows may be returned or admitted to model context is narrowed here.
 */
type Row = { id: string; experience?: ConversationExperience };
type Workspace<T extends Row> = { access: ConversationRecallAccess; conversations: T[] };

/** The asking chat's section, read only from its stored row in the asking access set; never from the request.
 *  No asking chat at all (conversationId absent) is the zeroOS web app: zeroOS. A given but missing, malformed,
 *  forged or cross-set asking chat is refused (null): it never defaults to zeroOS (auditor N1). */
export type AskingExperience = ConversationExperience | null;
export function recallExperienceOf(conversations: readonly Row[] | undefined, conversationId: unknown): AskingExperience {
  if (conversationId === undefined) return "zeroos";
  if (typeof conversationId !== "string" || !conversationId) return null;
  const row = conversations?.find((c) => c.id === conversationId);
  return row ? (row.experience === "zer0" ? "zer0" : "zeroos") : null;
}

/** Only rows that canonically belong to `experience` may be returned; unknown rows are refused. */
export function recallExperienceGate(experience: AskingExperience, workspaces: readonly Workspace<Row>[]) {
  const allowed = new Set<string>();
  for (const workspace of workspaces)
    for (const row of workspace.conversations)
      if (experience && conversationInExperience(row, experience)) allowed.add(workspace.access + "\u0000" + row.id);
  return (access: ConversationRecallAccess, conversationId: string) => allowed.has(access + "\u0000" + conversationId);
}

export function recallExperienceRows<T extends Row>(experience: AskingExperience, rows: readonly T[]): T[] {
  return experience ? rows.filter((row) => conversationInExperience(row, experience)) : [];
}

export function recallExperienceWorkspaces<T extends Row>(experience: AskingExperience, workspaces: readonly Workspace<T>[]): Workspace<T>[] {
  return workspaces.map((workspace) => ({ access: workspace.access, conversations: recallExperienceRows(experience, workspace.conversations) }));
}

/** Owner requirement: no Memory or Knowledge for ZER0 coding. A stored ZER0 coding chat's model context holds
 *  no Durable Memory or Knowledge. Its Conversation Recall stays, limited to ZER0 coding chats (recallExperienceGate).
 *  zeroOS and untagged Legacy chats are unchanged. */
export function sectionAdmitsPersonalContext(experience: AskingExperience): boolean {
  return experience === "zeroos";
}
