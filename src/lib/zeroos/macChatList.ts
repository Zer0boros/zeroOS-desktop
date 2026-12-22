import { presentationAccess } from "./nav";
import type { AccessLevel, Conversation } from "./types";
import type { ChatWorkspace } from "./store/types";

/** Every saved conversation set, in the order the Mac list prefers on an id clash. */
export const MAC_CHAT_SETS: readonly AccessLevel[] = ["admin", "user", "advanced"];

export type MacChatRow = { chat: Conversation; set: AccessLevel };

type ListState = {
  access: AccessLevel;
  localSeat: boolean | null;
  conversations: Conversation[];
  workspaces: Partial<Record<AccessLevel, ChatWorkspace>>;
};

/** True only on the local Mac seat, where administration is presented. */
export function showsEveryChatSet(state: Pick<ListState, "access" | "localSeat">) {
  return state.localSeat === true && presentationAccess(state.access, state.localSeat) === "admin";
}

/**
 * One chat list on the Mac (owner requirement: every chat shows in Recents; the lead's call
 * (AppArchitect): one list with every chat). On the local Mac seat it returns the conversations
 * of every saved set: the open set from the live list, the others from their saved workspaces.
 * Off the seat it returns only the open set, exactly as before. Rows keep their set so opening
 * one switches to that set first; nothing is moved or merged on disk.
 */
export function chatListRows(state: ListState): MacChatRow[] {
  const open = state.conversations.map((chat) => ({ chat, set: state.access }));
  if (!showsEveryChatSet(state)) return open;
  const seen = new Set(open.map((row) => row.chat.id));
  const rows = [...open];
  for (const set of MAC_CHAT_SETS) {
    if (set === state.access) continue;
    for (const chat of state.workspaces[set]?.conversations ?? []) {
      if (seen.has(chat.id)) continue;
      seen.add(chat.id);
      rows.push({ chat, set });
    }
  }
  return rows;
}
