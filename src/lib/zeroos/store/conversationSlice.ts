import { titleAfterUserMessage } from '../chatTitle';
import { studioContentLease } from '../studioAccess';
import { isChatDestinationProtected } from "../chatRequestOwnership";
import { continueConversation as continueConversationApi, transitionConversation as transitionConversationApi, hasBlankConversationSelection, loadConversationWorkspace, conversationDurability, recalledConversationSelection, rememberConversationSelection } from "../conversationApi";
import { conversationEffectivelyActive } from "../conversationLifecycle";
import { conversationInExperience } from "../../../../shared/contracts/conversationExperience";
import type { WorkspacePayload } from "../conversationDurability";
import { clearNewChatSelection, conversationSurface, recalledChatView, rememberChatView, draftConversation, newChatProjectId, rememberNewChatDraft, selectedNewChatDraft } from "../chatNavigation";
import type { StartupHydrationLease } from "../startupHydration";
import type { AccessLevel, ChatMessage, Conversation } from "../types";
import type { StoreSlice } from "./types";
import { adoptConversationIssuedFields, conversationShouldPersist, inboxPatch, now, persistConversationWorkspace, uid } from "./shared";

// Send and startup hydration must retain their workspace ticket. A focus
// response already in flight cannot adopt a revision ahead of either of them.
let selectedRead: AbortController | undefined;
const requiredReads = new Set<{ access: AccessLevel; valid: () => boolean }>();
export function holdSelectionRefresh(access: AccessLevel, valid: () => boolean) {
  const read = { access, valid };
  requiredReads.add(read);
  selectedRead?.abort();
  return () => { requiredReads.delete(read); };
}

export function mergeNewChatDraft(
  access: Parameters<typeof selectedNewChatDraft>[0],
  remote: WorkspacePayload,
  latest: { conversations: Conversation[]; currentId: string },
  retainCanonicalEmpty = false,
) {
  const drafts = latest.conversations.filter(conversation => !conversationShouldPersist(conversation));
  const canonical = remote.conversations;
  void retainCanonicalEmpty;
  const selectedDescriptor = selectedNewChatDraft(access);
  const descriptor = hasBlankConversationSelection(access) ? selectedDescriptor : undefined;
  if (selectedDescriptor && (!descriptor || canonical.some(conversation => conversation.id === selectedDescriptor.id))) {
    clearNewChatSelection();
  }
  const restored = descriptor && !canonical.some(conversation => conversation.id === descriptor.id)
    ? draftConversation(descriptor)
    : undefined;
  const retainedDrafts = drafts.filter(draft => draft.id !== restored?.id && !canonical.some(conversation => conversation.id === draft.id));
  const selectedDraft = [restored, ...retainedDrafts.filter(draft => draft.id === latest.currentId)]
    .find(draft => draft && conversationInExperience(draft, "zeroos"));
  return {
    conversations: [...(restored ? [restored] : []), ...retainedDrafts, ...canonical],
    currentId: selectedDraft?.id ?? recalledConversationSelection(access, remote, "zeroos"),
  };
}

export const createConversationSlice: StoreSlice<"resolveConversations" | "hydrateConversations" | "newConversation" | "continueConversation" | "transitionConversation" | "moveConversationToProject" | "selectConversation" | "refreshSelectedConversation" | "pinConversation" | "renameConversation" | "deleteConversation" | "pushUser" | "pushAssistant" | "setSending"> = (set, get) => ({

      resolveConversations: async (access) => {
        const valid=studioContentLease();
        if(!valid()) return;
        await conversationDurability.resolve(access, async () => { const remote=await loadConversationWorkspace(access);if(!valid())throw new Error('Content access changed; reload discarded.');return remote.workspace; }, (remote) => {
          if(!valid())throw new Error('Content access changed; reload discarded.');
          const latest = get().access === access ? get() : get().workspaces[access];
          const { conversations, currentId } = mergeNewChatDraft(access, remote, latest, true);
          const workspaces = { ...get().workspaces, [access]: { conversations, currentId } };
          set(get().access === access ? { conversations, currentId, workspaces, nav: recalledChatView(access,currentId) ?? conversationSurface(conversations.find(row=>row.id===currentId)) } : { workspaces });
        });
      },

      hydrateConversations: async (requestedAccess, lease?: StartupHydrationLease, readOnly = false) => {
        const access = requestedAccess ?? get().access;
        const contentCurrent = studioContentLease();
        const valid = () => contentCurrent() && (!lease || lease.valid());
        if (!valid()) return false;
        const ticket = conversationDurability.ticket(access);
        const state = get();
        const local = access === state.access ? { conversations: state.conversations, currentId: state.currentId } : state.workspaces[access];
        const releaseRefresh = holdSelectionRefresh(access, valid);
        try {
          const remote = await loadConversationWorkspace(access);
          if (!valid()) return false;
          if (!readOnly && !remote.exists && local.conversations.some(conversationShouldPersist)) {
            if (!conversationDurability.accept(access, remote.workspace, ticket)) return false;
            if (!valid()) return false;
            const saved=await conversationDurability.save(access,local.conversations.filter(conversationShouldPersist),local.currentId);if(!valid())return false;adoptConversationIssuedFields(get,set,access,saved);return Boolean(saved);
          }
          if (!valid()) return false;
          const latest = get().access === access ? get() : get().workspaces[access];
          const { conversations, currentId } = mergeNewChatDraft(access, remote.workspace, latest);
          return conversationDurability.accept(access, remote.workspace, ticket, () => {
            const workspaces = { ...get().workspaces, [access]: { conversations, currentId } };
            const surface = recalledChatView(access,currentId) ?? conversationSurface(conversations.find(row=>row.id===currentId));
            set(get().access === access ? { conversations, currentId, workspaces, ...(['chat','imagine'].includes(get().nav) ? {nav:surface} : {}) } : { workspaces });
          });
        } catch (error) {
          if (!valid()) return false;
          const latest = get().access === access ? get() : get().workspaces[access];
          if (!conversationDurability.get(access).candidate && latest.conversations.some(conversationShouldPersist)) {
            conversationDurability.retain(access, latest.conversations, latest.currentId);
          }
          conversationDurability.fail(access, error);
          get().addDiagnostic({
            code: "ZEROOS-CONV-002",
            type: "persistence",
            severity: "error",
            component: "Conversation Service",
            observed: error instanceof Error ? error.message : "Conversation load failed",
            expected: "Conversation workspace loaded from the zeroOS data root",
            next: "Check the data root and Supervisor API. Browser state remains available as a temporary fallback.",
          });
          return false;
        } finally {
          releaseRefresh();
        }
      },

      newConversation: (projectId) => {
        if (!conversationDurability.canEdit(get().access)) return;
        if (projectId && !get().projects.some(project => project.id === projectId && project.state === "active")) return;

        const id = uid("c");

        const createdAt = now();
        const conv: Conversation = {
          experience:'zeroos',

          id,

          title: "",

          createdAt,

          updatedAt: createdAt,

          projectId,

          messages: [],

        };

        set(inboxPatch(get, [conv, ...get().conversations], id, { nav: "chat", capability: "auto" }));
        rememberNewChatDraft({ id, access: get().access, createdAt, ...(projectId ? { projectId } : {}) });
        rememberConversationSelection(get().access, "");
        rememberChatView(get().access, id, 'chat');

      },

      continueConversation: async (sourceConversationId) => {
        const valid=studioContentLease();if(!valid())return false;
        const access = get().access;
        const source = get().conversations.find(conversation => conversation.id === sourceConversationId);
        if (!source || !conversationEffectivelyActive(source, get().projects)) return false;
        const base = conversationDurability.get(access);
        if (conversationDurability.protected(access) || base.revision === null) return false;
        try {
          const ticket = conversationDurability.ticket(access);
          const result = await continueConversationApi(access, sourceConversationId, base.revision);
          if(!valid())return false;
          if (!conversationDurability.accept(access, result.workspace, ticket)) {
            conversationDurability.fail(access, Object.assign(new Error("The server created a continuation while local work changed. Export local work before loading the server version."), { status: 409 }));
            return false;
          }
          const conversations = result.workspace.conversations;
          const currentId = result.conversation.id;
          const workspaces = {
            ...get().workspaces,
            [access]: { conversations, currentId },
          };
          set(get().access === access ? { conversations, currentId, workspaces, nav: "chat", capability: "auto" } : { workspaces });
          rememberConversationSelection(access, currentId);
          clearNewChatSelection();
          return true;
        } catch (error) {
          conversationDurability.fail(access, error);
          get().addDiagnostic({
            code: "ZEROOS-CONV-CONTINUE-001",
            type: "persistence",
            severity: "error",
            component: "Conversation Service",
            observed: error instanceof Error ? error.message : "Conversation continuation failed",
            expected: "A derived continuation conversation created from the selected source",
            next: "Keep the source conversation open and try again.",
          });
          return false;
        }
      },

      transitionConversation: async (conversationId, state, requestedAccess) => {
        const valid=studioContentLease();if(!valid())return false;
        const access = requestedAccess ?? get().access;
        // A new chat action, sent or stopped here before sending: an earlier refusal no longer describes it.
        conversationDurability.clearRefusal(access);
        const current = get();
        const local = access === current.access ? current : current.workspaces[access];
        const source = local.conversations.find(conversation => conversation.id === conversationId);
        const base = conversationDurability.get(access);
        if (!source || (source.projectId && !(source.state === "deleted" && state === "active"))
          || conversationDurability.protected(access) || base.revision === null || isChatDestinationProtected(access, conversationId)) return false;
        const ticket = conversationDurability.ticket(access);
        try {
          const workspace = await transitionConversationApi(access, conversationId, state, base.revision);
          if(!valid())return false;
          if (!conversationDurability.accept(access, workspace, ticket)) return false;
          const conversations = workspace.conversations;
          // The shared canonical currentId is only a hint; ordinary Chat never adopts a ZER0 row (Owner amendment 2026-10-16).
          const ordinary = (id: string) => conversations.some(conversation => conversation.id === id && conversationInExperience(conversation, "zeroos"));
          const currentId = ordinary(workspace.currentId) ? workspace.currentId : ordinary(local.currentId) ? local.currentId : "";
          const workspaces = { ...get().workspaces, [access]: { conversations, currentId } };
          set(get().access === access ? { conversations, currentId, workspaces } : { workspaces });
          return true;
        } catch (error) {
          // A definite Supervisor refusal changed nothing; with nothing unsaved it is shown without locking the list.
          if (valid() && conversationDurability.refuse(access, error, ticket)) return false;
          conversationDurability.fail(access, error);
          return false;
        }
      },

      moveConversationToProject: (id, projectId) => {
        if (!conversationDurability.canEdit(get().access)) return;
        const target = projectId?.trim() || null;
        const source = get().conversations.find(conversation => conversation.id === id);
        if (!source || !conversationEffectivelyActive(source, get().projects)) return;
        if (target && !get().projects.some((project) => project.id === target && project.state === "active")) return;
        const conversations = get().conversations.map((conversation) =>
          conversation.id === id
            ? { ...conversation, projectId: target ?? undefined, updatedAt: now() }
            : conversation,
        );
        const descriptor = selectedNewChatDraft(get().access);
        if (descriptor?.id === id) {
          const { version: _version, ...draft } = descriptor;
          rememberNewChatDraft({ ...draft, ...(target ? { projectId: target } : { projectId: undefined }) });
        }
        set(inboxPatch(get, conversations, get().currentId));
        persistConversationWorkspace(get,set);
      },

      selectConversation: (id) => {
        const reasoningOn = Boolean(get().reasoningChats[id]);
        const conversation = get().conversations.find(c => c.id === id && conversationInExperience(c, "zeroos"));
        if (!conversation) return;
        const imagine = conversationSurface(conversation) === 'imagine';
        clearNewChatSelection();
        set(
          inboxPatch(get, get().conversations, id, {
            nav: imagine ? "imagine" : "chat",
            capability: !imagine && reasoningOn ? "reasoning" : "auto",
          }),
        );
        rememberConversationSelection(get().access, id);
        rememberChatView(get().access, id, imagine ? 'imagine' : 'chat');
        void get().refreshSelectedConversation();
      },

      refreshSelectedConversation: async () => {
        selectedRead?.abort();
        const valid = studioContentLease();
        const {access, currentId, nav, conversations} = get();
        const saved = conversationDurability.get(access);
        const current = () => {
          const state = get();
          return valid() && (typeof document === 'undefined' || document.visibilityState !== 'hidden')
            && ![...requiredReads].some(read => read.access === access && read.valid())
            && state.access === access && state.currentId === currentId
            && state.nav === nav && state.conversations === conversations && !state.lifecycleRequest
            && ['ready','active'].includes(state.lifecycle) && !state.sending && !isChatDestinationProtected(access,currentId)
            && conversationDurability.get(access) === saved && !conversationDurability.protected(access);
        };
        if ((nav !== 'chat' && nav !== 'models' && nav !== 'history') || !currentId || saved.status !== 'saved' || saved.revision === null
            || saved.hydrationRequired || saved.refusal || !current()) return;
        // Search and Models also need the saved list while a new Chat exists
        // only in this tab. A local draft must never adopt a remote row's ID.
        const local = !conversationDurability.canonicalConversationIds(access).has(currentId);
        const stillDraft = () => {
          const descriptor = selectedNewChatDraft(access);
          const draft = conversations.find(row => row.id === currentId);
          return nav !== 'chat' && hasBlankConversationSelection(access) && descriptor?.id === currentId &&
            draft && draft.createdAt === descriptor.createdAt && draft.projectId === descriptor.projectId &&
            !draft.messages.length && !conversationShouldPersist(draft) && conversationInExperience(draft, 'zeroos') &&
            conversationEffectivelyActive(draft, get().projects);
        };
        if (local && !stillDraft()) return;
        const controller = new AbortController();
        selectedRead = controller;
        const timeout = setTimeout(() => controller.abort(), 8000);
        try {
          const {exists, workspace} = await loadConversationWorkspace(access, controller.signal);
          if (controller.signal.aborted || !current() || !exists || workspace.access !== access ||
              !Number.isSafeInteger(workspace.revision) || workspace.revision <= saved.revision) return;
          const target = workspace.conversations.find(row => row.id === currentId);
          if (local) {
            if (target || !stillDraft()) return;
          } else if (!target || !conversationInExperience(target, 'zeroos') ||
              !conversationEffectivelyActive(target, get().projects) || conversationSurface(target) !== 'chat') return;
          const ids = new Set(workspace.conversations.map(row => row.id));
          const drafts = conversations.filter(row => !conversationShouldPersist(row) && !ids.has(row.id));
          conversationDurability.accept(access, workspace, saved.generation, () => {
            set(inboxPatch(get, [...drafts, ...workspace.conversations], currentId));
          });
        } catch {
          // A failed observation is not a failed save. Preserve the existing selection and recovery state.
        } finally {
          clearTimeout(timeout);
          if (selectedRead === controller) selectedRead = undefined;
        }
      },

      pinConversation: (id, pinned) => {
        if (!conversationDurability.canEdit(get().access)) return;
        const source = get().conversations.find(conversation => conversation.id === id);
        if (!source || !conversationEffectivelyActive(source, get().projects)) return;

        const conversations = get().conversations.map((c) =>

          c.id === id ? { ...c, pinned: pinned ?? !c.pinned } : c,

        );

        set(inboxPatch(get, conversations, get().currentId));
        persistConversationWorkspace(get,set);

      },

      renameConversation: (id, title) => {
        if (!conversationDurability.canEdit(get().access)) return;
        const source = get().conversations.find(conversation => conversation.id === id);
        if (!source || !conversationEffectivelyActive(source, get().projects)) return;

        const next = title.trim();

        if (!next) return;

        const conversations = get().conversations.map((c) => (c.id === id ? { ...c, title: next } : c));

        set(inboxPatch(get, conversations, get().currentId));
        persistConversationWorkspace(get,set);

      },

      deleteConversation: async (id) => {
        if (!conversationDurability.canEdit(get().access) || isChatDestinationProtected(get().access, id)) return;
        const source = get().conversations.find(conversation => conversation.id === id);
        if (!source || !conversationEffectivelyActive(source, get().projects)) return;

        if (conversationShouldPersist(source)) {
          const changed = await get().transitionConversation(id, "deleted");
          if (!changed) return;
          if (get().currentId === id) {
            const next = get().conversations.find(conversation => conversation.id !== id && conversationInExperience(conversation, "zeroos") && conversationEffectivelyActive(conversation, get().projects));
            if (next) get().selectConversation(next.id);
            else get().newConversation();
          }
          return;
        }

        const reasoningChats = { ...get().reasoningChats };
        delete reasoningChats[id];
        set({ reasoningChats });

        const descriptor = selectedNewChatDraft(get().access);
        if (descriptor?.id === id) clearNewChatSelection();

        const rest = get().conversations.filter((c) => c.id !== id);

        if (rest.length === 0) {

          const freshId = uid("c");
          const createdAt = now();

          set(

            inboxPatch(

              get,

              [

                {

                  id: freshId,

                  title: "",

                  createdAt,

                  updatedAt: createdAt,

                  messages: [],

                },

              ],

              freshId,

              { nav: "chat" },

            ),

          );
          rememberNewChatDraft({ id: freshId, access: get().access, createdAt });
          rememberConversationSelection(get().access, "");
          persistConversationWorkspace(get,set);

          return;

        }

        const currentId = get().currentId === id ? rest[0].id : get().currentId;

        set(inboxPatch(get, rest, currentId, { nav: get().currentId === id ? "chat" : get().nav }));
        persistConversationWorkspace(get,set);

      },

      pushUser: (text, attachments, effectiveCapability) => {
        if (!conversationDurability.canEdit(get().access)) return "";

        const state = get();
        let { currentId, conversations } = state;
        const descriptor = selectedNewChatDraft(state.access);
        const selected = conversations.find(conversation => conversation.id === currentId);
        if (selected && !conversationEffectivelyActive(selected, state.projects)) return "";
        if (descriptor?.projectId && !state.projects.some(project => project.id === descriptor.projectId)) return "";
        const legacyProjectId = descriptor ? undefined : newChatProjectId(undefined, state.access);
        const projectId = descriptor?.projectId ?? legacyProjectId;
        if (projectId && !state.projects.some(project => project.id === projectId && project.state === "active")) return "";
        if (!currentId || !conversations.some((conversation) => conversation.id === currentId)) {
          const createdAt = descriptor?.createdAt ?? now();
          currentId = descriptor?.id ?? uid("c");
          conversations = [
            {
              id: currentId,
              title: "",
              createdAt,
              updatedAt: createdAt,
              ...(projectId ? { projectId } : {}),
              messages: [],
            },
            ...conversations,
          ];
        }
        const capability = effectiveCapability ?? state.capability;
        clearNewChatSelection();

        const userMsg: ChatMessage = {

          id: uid("m"),

          role: "user",

          content: text,

          createdAt: now(),

          capability,

          attachments,

        };

        const next = conversations.map((c) =>

          c.id === currentId

            ? {

                ...c,

                title:

                  titleAfterUserMessage(c.title, c.messages.length, text),

                updatedAt: now(),

                messages: [...c.messages, userMsg],

              }

            : c,

        );

        set(

          inboxPatch(get, next, currentId, {

            sending: true,

          }),

        );
        persistConversationWorkspace(get,set);

        return userMsg.id;

      },

      pushAssistant: (content, extra, conversationId) => {
        if (!conversationDurability.canEdit(get().access)) return;

        const { currentId, capability } = get();
        const targetId = conversationId ?? currentId;
        const target = get().conversations.find(conversation => conversation.id === targetId);
        if (target && !conversationEffectivelyActive(target, get().projects)) return;

        const asst: ChatMessage = {

          id: uid("m"),

          role: "assistant",

          content,

          createdAt: now(),

          capability,

          ...extra,

        };

        const next = get().conversations.map((c) =>

          c.id === targetId ? { ...c, updatedAt: now(), messages: [...c.messages, asst] } : c,

        );

        set(

          inboxPatch(get, next, currentId, {

            sending: false,

          }),

        );
        persistConversationWorkspace(get,set);

      },

      setSending: (sending) => set({ sending }),


});
