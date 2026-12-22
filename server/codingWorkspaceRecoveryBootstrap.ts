import { initializeWorkspaceRecoveryObserver } from './codingWorkspaceRecoveryObservation.js';
/** Only launcher control-plane environment supplies this fixed binary binding.
 * No HTTP/model field reaches it. Missing binding leaves V1 development usable;
 * V3/V4 Supervisor Start explicitly refuses before READY. */
export async function initializeLauncherRecoveryObserver() {
 const binary=process.env.ZEROOS_RECOVERY_OBSERVER_PATH,sha256=process.env.ZEROOS_RECOVERY_OBSERVER_SHA256;
 if(!binary&&!sha256)return;
 if(!binary||!sha256||!/^[a-f0-9]{64}$/.test(sha256))throw new Error('Invalid trusted recovery observer bootstrap.');
 await initializeWorkspaceRecoveryObserver({path:binary,sha256});
}
