import type { Conversation, Project } from "./types";

/** Display hint only. The Supervisor independently resolves canonical eligibility. */
export function conversationEffectivelyActive(conversation: Conversation, projects: readonly Project[]): boolean {
  if (conversation.state === "archived") return false;
  if (conversation.state !== undefined && conversation.state !== "active") return false;
  if (!conversation.projectId) return true;
  return projects.some(project => project.id === conversation.projectId && project.state === "active");
}
