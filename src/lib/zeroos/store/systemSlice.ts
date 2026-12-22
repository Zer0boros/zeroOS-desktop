import { DEFAULT_NAV } from "../nav";
import { dataRootApi as dataRootOps } from "../dataRootApi";
import type { StoreSlice } from "./types";
import { readyResidency } from "./shared";

export const createSystemSlice: StoreSlice<"startBackup" | "tickBackup" | "tickRecovery" | "pauseAgent" | "tickActiveTask" | "cancelTask" | "setTailscale" | "refreshDataRoot" | "useDataLocation" | "repairDataRoot"> = (set, get) => ({

      startBackup: () => {

        if (get().backupPhase !== "idle" && get().backupPhase !== "done" && get().backupPhase !== "exceptions") return;

        set({ backupPhase: "preparing", backupPct: 4 });

      },

      tickBackup: () => {

        const { backupPhase, backupPct } = get();

        if (backupPhase === "idle" || backupPhase === "done" || backupPhase === "exceptions") return;

        if (backupPhase === "preparing" && backupPct >= 12) {

          set({ backupPhase: "copying", backupPct: 13 });

          return;

        }

        if (backupPhase === "copying" && backupPct >= 72) {

          set({ backupPhase: "verifying", backupPct: 73 });

          return;

        }

        if (backupPhase === "verifying" && backupPct >= 92) {

          set({ backupPhase: "finalizing", backupPct: 93 });

          return;

        }

        if (backupPhase === "finalizing" && backupPct >= 100) {

          set({ backupPhase: "done", backupPct: 100 });

          return;

        }

        set({ backupPct: Math.min(100, backupPct + 4) });

      },

      tickRecovery: () => {

        if (get().lifecycle !== "recovery") return;

        const pct = get().recoveryPct;

        if (pct >= 100) {

          set({

            lifecycle: "ready",

            recoveryPct: 100,

            residency: readyResidency(),

            nav: DEFAULT_NAV[get().access],

          });

          return;

        }

        set({ recoveryPct: Math.min(100, pct + 6) });

      },

      pauseAgent: (id) =>

        set({

          agents: get().agents.map((a) =>

            a.id === id ? { ...a, status: a.status === "paused" ? "idle" : "paused" } : a,

          ),

        }),

      tickActiveTask: () => {

        const task = get().activeTask;

        if (!task) return;

        if (task.progress >= 100) {

          set({

            activeTask: null,

            lifecycle: "ready",

            sending: false,

          });

          get().pushAssistant("The image is ready. It stayed on this Mac — nothing was sent anywhere.", {

            capability: "image",

          });

          return;

        }

        const progress = Math.min(100, task.progress + 6);

        const steps = task.steps.map((s, i) => {

          const cut = Math.floor((progress / 100) * task.steps.length);

          if (i < cut) return { ...s, state: "done" as const };

          if (i === cut) return { ...s, state: "work" as const };

          return { ...s, state: "queued" as const };

        });

        set({ activeTask: { ...task, progress, steps, step: steps.find((s) => s.state === "work")?.label ?? "Finishing" } });

      },

      cancelTask: () => set({ activeTask: null, lifecycle: "ready", sending: false }),

      setTailscale: (on) => set({ tailscale: on }),

      refreshDataRoot: async () => {
        const observed = await dataRootOps.configured();
        if (!observed.ok) return null;
        set({ dataRootPath: observed.data.path, dataRootInfo: observed.data.info });
        return observed.data.info;
      },

      useDataLocation: async (path, intent, expectedConfiguredIdentity) => {
        if (!intent) return { ok: false, message: "Choose an explicit storage action." };
        const observed = await dataRootOps.configured();
        if (!observed.ok) return { ok: false, message: "Configured data location unavailable. Try again." };
        const current = observed.data;
        if (expectedConfiguredIdentity !== current.identity) return { ok: false, message: "Data location changed. Refresh and try again." };
        const st = await dataRootOps.status(path);
        if (!st.ok) return { ok: false, message: st.error.message };
        const dest = st.data;
        if (dest.configuredIdentity !== current.identity) return { ok: false, message: "Data location changed. Refresh and try again." };
        if (dest.current) return { ok: true, message: "Already using this data root." };
        if (dest.relocationState === "incomplete") return { ok: false, message: "This folder contains an unfinished data-root relocation and cannot be selected, adopted, or repaired." };
        if (intent === "create" && current.populated) return { ok: false, message: "Moving existing data requires the separate Move confirmation." };
        const result = intent === "move" ? await dataRootOps.move(current.path, dest.path)
          : intent === "adopt" ? await dataRootOps.adopt(dest.path, current.identity)
          : await dataRootOps.create(dest.path, current.identity);
        if (!result.ok) return { ok: false, message: result.error.message };
        set({ dataRootPath: result.data.path, dataRootInfo: result.data });
        return { ok: true, message: intent === "adopt"
          ? `Using ${result.data.path}. Previous data remains at ${current.path}; no data was moved.`
          : intent === "move" ? `${result.data.relocation?.message ?? "New root active; previous copy retained."}${result.data.relocation?.warning ? ` ${result.data.relocation.warning}` : ""}`
          : "Data location ready." };
      },

      repairDataRoot: async () => {

        const path = get().dataRootPath;

        if (!path) return { ok: false, message: "No data location is set." };

        const result = await dataRootOps.repair(path);

        if (!result.ok) return { ok: false, message: result.error.message };

        set({ dataRootInfo: result.data });

        return { ok: true };

      },
});
