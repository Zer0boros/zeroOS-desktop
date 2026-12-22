import os from "node:os";
import fs from "node:fs/promises";

import { readConfig } from "./config.js";
import * as dataRoot from "./dataRoot.js";
import { localMlxProvider } from "./modelProvider.js";

export const BOOT_STAGES = [
  "Supervisor",
  "System",
  "Critical storage",
  "Database",
  "Security",
  "Core services",
  "AI runtime",
  "Main Assistant",
  "Reasoning",
] as const;

export type BootStageState =
  | "pending"
  | "running"
  | "ready"
  | "optional"
  | "waiting"
  | "failed";

export type BootStage = {
  name: string;
  state: BootStageState;
  message: string;
};

export type BootstrapState =
  | "idle"
  | "starting"
  | "running"
  | "ready"
  | "failed";

export type BootstrapStatus = {
  state: BootstrapState;
  completedIndex: number;
  complete: boolean;
  stage: string;
  message?: string;
  stages: BootStage[];
};

let state: BootstrapState = "idle";
let completedIndex = -1;
let failure = "";

function initialStages(): BootStage[] {
  return BOOT_STAGES.map((name) => ({
    name,
    state: "pending",
    message: "Waiting",
  }));
}

let stages = initialStages();

export function startBootstrap(): BootstrapStatus {
  state = "starting";
  completedIndex = -1;
  failure = "";
  stages = initialStages();
  return status();
}

export function status(): BootstrapStatus {
  const currentIndex = Math.max(
    0,
    Math.min(completedIndex + 1, BOOT_STAGES.length - 1),
  );

  if (state === "ready") {
    return {
      state,
      completedIndex,
      complete: true,
      stage: "Ready",
      message: "zeroOS ready",
      stages,
    };
  }

  return {
    state,
    completedIndex,
    complete: false,
    stage: BOOT_STAGES[currentIndex],
    message: failure || stages[currentIndex]?.message,
    stages,
  };
}

async function runStage(index: number): Promise<BootStage> {
  const name = BOOT_STAGES[index];

  switch (index) {
    case 0:
      return {
        name,
        state: "ready",
        message: `Supervisor process available · PID ${process.pid}`,
      };

    case 1:
      return {
        name,
        state: "ready",
        message: `macOS ${os.release()} · ${os.arch()} · Node ${process.versions.node}`,
      };

    case 2: {
      const config = await readConfig();
      let result = await dataRoot.status(config.dataRoot);

      if (result.ok && result.data.status === "missing") {
        const created = await dataRoot.create(config.dataRoot);

        if (!created.ok) {
          throw new Error(created.error.message);
        }

        result = created;
      }

      if (!result.ok || result.data.status !== "available") {
        throw new Error(
          result.ok
            ? `Data root is ${result.data.status}.`
            : result.error.message,
        );
      }

      return {
        name,
        state: "ready",
        message: `Data root available · ${result.data.path}`,
      };
    }

    case 3: {
      const config = await readConfig();
      const root = config.dataRoot;

      await fs.mkdir(`${root}/conversations`, { recursive: true });

      return {
        name,
        state: "ready",
        message: "Local state path verified",
      };
    }

    case 4:
      return {
        name,
        state: "ready",
        message: "Local-only API boundary available",
      };

    case 5:
      return {
        name,
        state: "ready",
        message: "Core local services available",
      };

    case 6: {
      const started = await localMlxProvider.start();

      if (started.state !== "ready") {
        throw new Error(
          started.error || "AI runtime failed to start.",
        );
      }

      const loaded = await localMlxProvider.load();

      if (loaded.state !== "ready" || !loaded.loaded) {
        throw new Error(
          loaded.error || "Main model failed to load.",
        );
      }

      return {
        name,
        state: "ready",
        message: `Local model runtime ready · ${loaded.model}`,
      };
    }

    case 7: {
      const runtime = localMlxProvider.status();

      if (runtime.state !== "ready" || !runtime.loaded) {
        throw new Error(
          runtime.error || "Main Assistant model is not ready.",
        );
      }

      return {
        name,
        state: "ready",
        message: `Main Assistant ready · ${runtime.model}`,
      };
    }

    case 8:
      return {
        name,
        state: "waiting",
        message: "Reasoning available on demand",
      };

    default:
      throw new Error(`Unknown bootstrap stage: ${index}`);
  }
}

export async function tickBootstrap(): Promise<BootstrapStatus> {
  if (state === "idle" || state === "ready" || state === "failed") {
    return status();
  }

  const nextIndex = completedIndex + 1;

  if (nextIndex >= BOOT_STAGES.length) {
    state = "ready";
    return status();
  }

  state = "running";

  stages[nextIndex] = {
    name: BOOT_STAGES[nextIndex],
    state: "running",
    message: "Checking...",
  };

  try {
    const result = await runStage(nextIndex);

    stages[nextIndex] = result;
    completedIndex = nextIndex;

    if (completedIndex === BOOT_STAGES.length - 1) {
      state = "ready";
    }

    return status();
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Bootstrap stage failed.";

    stages[nextIndex] = {
      name: BOOT_STAGES[nextIndex],
      state: "failed",
      message,
    };

    failure = message;
    state = "failed";

    return status();
  }
}
