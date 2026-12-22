import type { StoredConversation } from "./conversations.js";
import type { ProjectRecord } from "./projects.js";

export type EffectiveConversationState = "active" | "archived" | "deleted";

/** Project IDs can be preserved in both stores when a mixed Project is split. */
export function projectForConversation(conversation: StoredConversation, projects: readonly ProjectRecord[]) {
  return conversation.projectId ? projects.find(item => item.id === conversation.projectId &&
    (!item.experience || item.experience === (conversation.experience ?? "zeroos"))) : undefined;
}

/** Resolve serving eligibility from canonical conversation and Project records. */
export function effectiveConversationState(conversation: StoredConversation, projects: readonly ProjectRecord[]): EffectiveConversationState {
  const project = projectForConversation(conversation, projects);
  if (conversation.projectId && !project) throw new Error(`Conversation ${conversation.id} references an unavailable Project.`);
  if (conversation.state === undefined) {
    if (project?.state === "deleted") throw new Error(`Conversation ${conversation.id} has incompatible Project lifecycle state.`);
    return project?.state ?? "active";
  }
  if (conversation.state === "active") {
    if (project?.state !== undefined && project.state !== "active") throw new Error(`Conversation ${conversation.id} has incompatible Project lifecycle state.`);
    return "active";
  }
  if (conversation.state === "archived") {
    if (conversation.archiveCause?.kind === 'member' && conversation.archiveCause.projectId === conversation.projectId && (project?.state === 'active'||project?.state === 'archived')) return 'archived';
    if (conversation.archiveCause?.kind === "individual" && !conversation.projectId) return "archived";
    if (conversation.archiveCause?.kind === "project" && conversation.projectId === conversation.archiveCause.projectId && project?.state === "archived") return "archived";
  }
  if (conversation.state === "deleted") return "deleted";
  throw new Error(`Conversation ${conversation.id} has incompatible Project lifecycle state.`);
}

export function activeConversations<T extends StoredConversation>(conversations: readonly T[], projects: readonly ProjectRecord[]): T[] {
  return conversations.filter(conversation => servingConversationState(conversation, projects) === "active");
}

/** An invalid record is ineligible in collection views; direct operations use the throwing resolver above. */
export function servingConversationState(conversation: StoredConversation, projects: readonly ProjectRecord[]): EffectiveConversationState | undefined {
  try { return effectiveConversationState(conversation, projects); }
  catch { return undefined; }
}
