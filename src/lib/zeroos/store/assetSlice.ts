import type { StoreSlice } from "./types";

export const createAssetSlice: StoreSlice<"addAsset"> = (set, get) => ({

      addAsset: (asset) => {
        const current = get().assets;
        if (current.some((item) => item.id === asset.id)) return;
        set({ assets: [asset, ...current] });
      },


});
