import { studioContentLease } from '../studioAccess';
import { clearDeletedProjectSelection, detachMissingDraftProject } from "../chatNavigation";
import { conversationDurability, rememberConversationSelection } from "../conversationApi";
import { archiveProject as archiveProjectApi, createProject, deleteProject as deleteWorkspaceProject, listProjects, reviewProjectArchive, reviewProjectDelete, reviewDeletedProjectRestore, restoreDeletedProject, restoreProject as restoreProjectApi, updateProject } from "../projectsApi";
import { allowsStartupHydration, type StartupHydrationLease } from "../startupHydration";
import type { Project } from "../types";
import type { StoreSlice } from "./types";
import { LEGACY_PROJECT_IDS, conversationShouldPersist } from "./shared";

export const createProjectSlice: StoreSlice<"hydrateProjects" | "addProject" | "renameProject" | "archiveProject" | "restoreProject" | "deleteProject"> = (set, get) => ({

      hydrateProjects: async (lease?: StartupHydrationLease, readOnly = false) => {
        const contentCurrent = studioContentLease();
        const valid = () => contentCurrent() && allowsStartupHydration(get().lifecycle) && (!lease || lease.valid());
        const applyProjects = (projects: Project[]) => {
          const descriptor = detachMissingDraftProject(new Set(projects.filter(project => project.state === "active" || project.state === undefined).map(project => project.id)));
          const state = get();
          if (!descriptor) {
            set({ projects });
            return;
          }
          const workspaces = { ...state.workspaces };
          const workspace = descriptor.access === state.access ? state : workspaces[descriptor.access];
          const conversations = workspace.conversations.map(conversation => conversation.id === descriptor.id && !conversationShouldPersist(conversation)
            ? { ...conversation, projectId: undefined }
            : conversation);
          workspaces[descriptor.access] = { conversations, currentId: workspace.currentId };
          set({ projects, workspaces, ...(descriptor.access === state.access ? workspaces[descriptor.access] : {}) });
        };
        if (!valid()) return;
        const localProjects = get().projects.filter((project) => !LEGACY_PROJECT_IDS.has(project.id));
        try {
          const remote = await listProjects();
          if (!valid()) return;

          if (!readOnly && !remote.exists && localProjects.length > 0) {
            // Migrate only user-created records from the former browser slice.
            // The old demo cards are intentionally excluded from disk.
            for (const project of localProjects) {
              if (!valid()) return;
              await createProject(project);
            }
            if (!valid()) return;
            const migrated = await listProjects();
            if (!valid()) return;
            applyProjects(migrated.projects);
            return;
          }

          // Projects Service is authoritative. An empty or missing store is a
          // real empty state, never a reason to restore browser demo records.
          applyProjects(remote.projects);
        } catch (error) {
          if (!valid()) return;
          // Do not fall back to stale browser projects when the Supervisor
          // store cannot be read; disk wins for this slice.
          set({ projects: [] });
          get().addDiagnostic({
            code: "ZEROOS-PROJECT-001",
            type: "persistence",
            severity: "error",
            component: "Projects Service",
            observed: error instanceof Error ? error.message : "Project load failed",
            expected: "Projects loaded from the zeroOS data root",
            next: "Check the data root and local API, then reopen Projects.",
          });
        }
      },

      archiveProject: async (id, reviewed, selected) => {
        if (["user", "advanced", "admin"].some(access => conversationDurability.protected(access as "user" | "advanced" | "admin"))) return false;
        try {
          const review = reviewed ?? await reviewProjectArchive(id);
          if (review.project.id !== id) return false;
          const chosen = selected ?? review.members.map(({ access, id }) => ({ access, id }));
          if (["user", "advanced", "admin"].some(access => conversationDurability.protected(access as "user" | "advanced" | "admin"))) return false;
          const project = await archiveProjectApi(id, { token: review.token, selected: chosen });
          const current = get();
          clearDeletedProjectSelection(id, false);
          const workspaces = { ...current.workspaces };
          for (const access of ["user", "advanced", "admin"] as const) {
            const local = access === current.access ? current : workspaces[access];
            workspaces[access] = { conversations: local.conversations.map(conversation =>
              conversation.projectId === id && !conversationShouldPersist(conversation)
                ? { ...conversation, projectId: undefined } : conversation), currentId: local.currentId };
          }
          set({ projects: current.projects.map(item => item.id === project.id ? project : item),
            workspaces, ...workspaces[current.access] });
          for (const access of ["user", "advanced", "admin"] as const) {
            if (conversationDurability.protected(access)) conversationDurability.fail(access, Object.assign(new Error("Project Archive completed while local chats changed. Preserve local work before loading the server version."), { status: 409 }));
            else await get().hydrateConversations(access);
          }
          return true;
        } catch (error) {
          get().addDiagnostic({ code: "ZEROOS-PROJECT-ARCHIVE-001", type: "persistence", severity: "error",
            component: "Projects Service", observed: error instanceof Error ? error.message : "Project archive failed",
            expected: "Project archive state saved by the Supervisor",
            next: "Check the local API and retry Archive project." });
          return false;
        }
      },

      restoreProject: async (id, restoreChats = true) => {
        const accesses = ["user", "advanced", "admin"] as const;
        if (accesses.some(access => conversationDurability.protected(access))) return false;
        try {
          const current = get().projects.find(item => item.id === id);
          const project = current?.state === "deleted"
            ? await (async () => {
                const review = await reviewDeletedProjectRestore(id);
                if (accesses.some(access => conversationDurability.protected(access))) return undefined;
                return restoreDeletedProject(id, review.token, restoreChats ? review.members.map(({ access, id }) => ({ access, id })) : []);
              })()
            : await restoreProjectApi(id);
          if (!project) return false;
          set({ projects: get().projects.map(item => item.id === project.id ? project : item) });
          let reconciled = true;
          for (const access of accesses) {
            if (conversationDurability.protected(access)) {
              conversationDurability.fail(access, Object.assign(new Error("Project Restore completed while local chats changed. Preserve local work before loading the server version."), { status: 409 }));
              reconciled = false;
            } else if (!await get().hydrateConversations(access)) reconciled = false;
          }
          if (!reconciled) get().addDiagnostic({ code: "ZEROOS-PROJECT-RESTORE-002", type: "persistence", severity: "error",
            component: "Projects Service", observed: "Project restored by the Supervisor, but conversation workspaces did not all reconcile.",
            expected: "Restored Project and all conversation workspaces loaded from the Supervisor",
            next: "Preserve any local work, then load the server version before continuing." });
          return reconciled;
        } catch (error) {
          get().addDiagnostic({ code: "ZEROOS-PROJECT-RESTORE-001", type: "persistence", severity: "error",
            component: "Projects Service", observed: error instanceof Error ? error.message : "Project restore failed",
            expected: "Project restored by the Supervisor",
            next: "Check the local API and retry Restore project." });
          return false;
        }
      },

      addProject: async () => {
        try {
          const project = await createProject({
            name: "New project",
            note: "A focused working set on this Mac.",
          });
          set({ projects: [project, ...get().projects] });
        } catch (error) {
          get().addDiagnostic({
            code: "ZEROOS-PROJECT-002",
            type: "persistence",
            severity: "error",
            component: "Projects Service",
            observed: error instanceof Error ? error.message : "Project creation failed",
            expected: "Project saved under the zeroOS data root",
            next: "Check the data root and local API, then retry New project.",
          });
        }
      },

      renameProject: async (id, name) => {
        const next = name.trim();
        if (!next) return false;
        try {
          const project = await updateProject(id, { name: next });
          set({ projects: get().projects.map((item) => item.id === project.id ? project : item) });
          return true;
        } catch (error) {
          get().addDiagnostic({
            code: "ZEROOS-PROJECT-003",
            type: "persistence",
            severity: "error",
            component: "Projects Service",
            observed: error instanceof Error ? error.message : "Project rename failed",
            expected: "Project name saved under the zeroOS data root",
            next: "Check the data root and local API, then retry Rename project.",
          });
          return false;
        }
      },

      deleteProject: async (id, deleteChats, reviewed) => {
        const accesses = ["user", "advanced", "admin"] as const;
        if (accesses.some(access => conversationDurability.protected(access))) return false;
        try {
          const review = reviewed ?? await reviewProjectDelete(id);
          if (review.project.id !== id) return false;
          if (accesses.some(access => conversationDurability.protected(access))) return false;
          const result = await deleteWorkspaceProject(id, review.token,
            deleteChats ? review.members.map(({ access, id }) => ({ access, id })) : []);
          const current = get();
          const workspaces = { ...current.workspaces };
          for (const access of accesses) {
            const local = access === current.access ? current : workspaces[access];
            const matches = (conversation: typeof local.conversations[number]) => conversation.projectId === result.id && !conversationShouldPersist(conversation);
            const conversations = local.conversations.map(conversation => matches(conversation) ? { ...conversation, projectId: undefined } : conversation);
            const currentId = conversations.some(conversation => conversation.id === local.currentId) ? local.currentId : "";
            workspaces[access] = { conversations, currentId };
            if (currentId !== local.currentId) rememberConversationSelection(access, currentId);
          }
          clearDeletedProjectSelection(result.id, deleteChats);
          set({ projects: current.projects.map(project => project.id === result.id ? result : project), workspaces, ...workspaces[current.access] });
          for (const access of accesses) {
            if (conversationDurability.protected(access)) conversationDurability.fail(access, Object.assign(new Error("Project deletion completed while local chats changed. Export local work before loading the server version."), { status: 409 }));
            else await get().hydrateConversations(access);
          }
          return true;
        } catch (error) {
          for (const access of ["user", "advanced", "admin"] as const) conversationDurability.fail(access, new Error("Project deletion did not complete or its response was lost. Some workspaces may already have changed. Export local work and load the server version before continuing."));
          get().addDiagnostic({
            code: "ZEROOS-PROJECT-004",
            type: "persistence",
            severity: "error",
            component: "Projects Service",
            observed: error instanceof Error ? error.message : "Project deletion failed",
            expected: "Project and selected chat policy saved under the zeroOS data root",
            next: "Check the data root and local API, then retry Delete project.",
          });
          return false;
        }
      },


});
