import type { Lifecycle } from "./types";

export function allowsStartupHydration(lifecycle: Lifecycle): boolean {
  return lifecycle === "ready" || lifecycle === "active";
}

export type StartupHydrationLease = Readonly<{
  valid: () => boolean;
}>;

export type StartupHydrationCoordinator = {
  transition: (
    lifecycle: Lifecycle,
    key: string,
    hydrate: (lease: StartupHydrationLease) => Promise<unknown>,
  ) => Promise<void> | null;
  cancel: () => void;
};

/**
 * Admit each automatic persistence hydration once per running lifecycle.
 * A transition away from READY/ACTIVE permanently invalidates every lease
 * issued in that lifecycle, including hydration already awaiting I/O.
 */
export function createStartupHydrationCoordinator(): StartupHydrationCoordinator {
  let generation = 0;
  let eligible = false;
  const started = new Set<string>();

  const close = () => {
    generation += 1;
    eligible = false;
    started.clear();
  };

  return {
    transition(lifecycle, key, hydrate) {
      const nextEligible = allowsStartupHydration(lifecycle);
      if (!nextEligible) {
        if (eligible || started.size > 0) close();
        return null;
      }

      if (!eligible) eligible = true;
      if (started.has(key)) return null;
      started.add(key);
      const ownedGeneration = generation;
      const lease: StartupHydrationLease = Object.freeze({
        valid: () => ownedGeneration === generation && eligible && started.has(key),
      });

      return Promise.resolve().then(async () => {
        if (!lease.valid()) return;
        await hydrate(lease);
      });
    },
    cancel: close,
  };
}
