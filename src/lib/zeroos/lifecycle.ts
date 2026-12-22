import type { Lifecycle } from "./types";

export function lifecycleLabel(life: Lifecycle) {
  switch (life) {
    case "off":
      return "OFF";
    case "starting":
      return "STARTING";
    case "ready":
      return "READY";
    case "active":
      return "ACTIVE";
    case "stopping":
      return "STOPPING";
    case "startup_failed":
      return "STARTUP FAILED";
    case "recovery":
      return "RECOVERY";
  }
}

export function lifecycleVariant(life: Lifecycle): "ready" | "warn" | "fail" | "recovery" | "active" | "default" {
  switch (life) {
    case "ready":
      return "ready";
    case "active":
      return "active";
    case "starting":
    case "stopping":
      return "warn";
    case "startup_failed":
      return "fail";
    case "recovery":
      return "recovery";
    default:
      return "default";
  }
}
