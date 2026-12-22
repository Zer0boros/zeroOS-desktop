"use client";

import { OverviewView } from "./system/Overview";

export { OverviewView } from "./system/Overview";
export { DiagnosticsView } from "./system/Diagnostics";
export { StorageView } from "./system/Storage";
export { BackupView } from "./system/BackupRecovery";
export { SecurityView } from "./system/Security";
export { PowerView } from "./system/Power";
export { RecoveryView } from "./system/Recovery";
export { RamPoliceView } from "./system/RamPolice";
export { NetworkView } from "./system/Network";
export { LogsView } from "./system/Logs";
export { PermissionsView } from "./system/Permissions";

export function SystemView() {
  return <OverviewView />;
}
