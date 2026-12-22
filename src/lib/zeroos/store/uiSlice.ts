import type { StoreSlice } from "./types";
import { now, uid } from "./shared";

export const createUiSlice: StoreSlice<"addDiagnostic" | "updateSettings" | "selectFile" | "selectAgent" | "selectDiag" | "addFile" | "setBackupVault" | "simulateBackup" | "setTheme"> = (set, get) => ({

      addDiagnostic: (d) =>

        set({ diagnostics: [{ ...d, at: now() }, ...get().diagnostics].slice(0, 40) }),

      updateSettings: (patch) => set({ settings: { ...get().settings, ...patch } }),

      selectFile: (id) => set({ selectedFile: id }),

      selectAgent: (id) => set({ selectedAgent: id }),

      selectDiag: (id) => set({ selectedDiag: id }),

      addFile: () => {

        const id = uid("f");

        set({

          files: [

            { id, name: "untitled.md", type: "Markdown", modified: "Just now", size: "1 KB" },

            ...get().files,

          ],

          selectedFile: id,

        });

      },

      setBackupVault: (backupVault) => set({ backupVault }),

      simulateBackup: (kind) =>

        set({

          backupPhase: "exceptions",

          backupPct: kind === "fail" ? 38 : 100,

        }),

      setTheme: (theme) => set({ theme }),


});
