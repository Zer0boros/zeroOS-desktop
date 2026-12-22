import * as supervisor from "./supervisor.js";

/** Import-safe signal path: retain the control plane and recovery evidence on failure. */
export async function shutdownForSignal() {
  supervisor.stop();
  await supervisor.waitForCurrentTransition();
  const current = supervisor.status();
  if (current.lifecycle !== "off") {
    await supervisor.prepareDirtyWorkspaceRetirement();
  }
}
