import type { StoreSlice } from "./types";
import { now, uid } from "./shared";

export const createMemorySlice: StoreSlice<"addMemory" | "selectMemory"> = (set, get) => ({

      addMemory: () => {

        const id = uid("mem");

        set({

          memories: [

            {

              id,

              title: "New memory",

              body: "A fact you want zeroOS to keep locally.",

              kind: "fact",

              confidence: "medium",

              tags: ["manual"],

              at: now(),

            },

            ...get().memories,

          ],

          selectedMemory: id,

        });

      },

      selectMemory: (id) => set({ selectedMemory: id }),


});
