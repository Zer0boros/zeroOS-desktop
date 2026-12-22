export const OFFLINE_TOOLING_ENV = Object.freeze({
  NPM_CONFIG_OFFLINE: "true",
  NPM_CONFIG_UPDATE_NOTIFIER: "false",
  NPM_CONFIG_AUDIT: "false",
  NPM_CONFIG_FUND: "false",
  NPM_CONFIG_REGISTRY: "http://127.0.0.1:9/",
  NO_UPDATE_NOTIFIER: "1",
  PIP_NO_INDEX: "1",
  PIP_DISABLE_PIP_VERSION_CHECK: "1",
  PIP_CONFIG_FILE: "/dev/null",
  HF_HUB_OFFLINE: "1",
  HF_HUB_DISABLE_TELEMETRY: "1",
  TRANSFORMERS_OFFLINE: "1",
  DO_NOT_TRACK: "1",
});

export function controlledOfflineToolKey(name) {
  const upper = name.toUpperCase();
  // npm inside a lifecycle script can prefer lowercase keys over uppercase ones.
  return Object.hasOwn(OFFLINE_TOOLING_ENV, upper) || upper === "PIP_FIND_LINKS";
}

export function offlineToolEnvironment(env) {
  return { ...Object.fromEntries(Object.entries(env).filter(([name]) => !controlledOfflineToolKey(name))),
    ...OFFLINE_TOOLING_ENV };
}
