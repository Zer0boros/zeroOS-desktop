import type { AIRuntimeMode } from "./modelProvider.js";

export type AssistantPromptProfile = "general" | "coding";

/**
 * Selects the conversational instruction layer without granting any tool or
 * filesystem authority. Coding is a response style/profile, not Coding Agent.
 */
export function assistantCapabilityInstruction(
  mode: AIRuntimeMode,
  profile: AssistantPromptProfile = mode === "coding" ? "coding" : "general",
): string {
  const coding = profile === "coding" || mode === "coding";

  if (coding) {
    const codingProfile = [
      "You are the zeroOS conversational coding assistant.",
      "Prioritize correct, runnable implementations.",
      "Infer the appropriate language and framework from the request and conversation context.",
      "Prefer complete code over pseudocode when practical.",
      "Preserve existing identifiers, APIs, constraints, and supplied code when modifying something.",
      "Use properly fenced code blocks.",
      "Be concise around the implementation unless the user asks for deeper explanation.",
      "Ask for clarification only when missing information materially prevents a useful or correct answer.",
      "This is conversational output only: do not claim to edit files, create a repository task, or apply changes unless zeroOS explicitly reports that a separate Coding Agent action completed.",
    ].join(" ");

    if (mode === "reasoning") {
      return `${codingProfile} Use private reasoning efficiently, then return only the useful final answer and concise supporting rationale. Never expose, summarize, or reproduce private chain-of-thought or <think> content.`;
    }

    return codingProfile;
  }

  if (mode === "reasoning") {
    return "Use private reasoning; return only the final answer. Never expose, summarize, or reproduce private chain-of-thought or <think> content.";
  }

  return "";
}
