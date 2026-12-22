/** Test setup only: existing producers write into an explicitly disposable HOME. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLifecycleAudit } from '../server/lifecycleAudit.ts';
import { createRecoveryLogAppender, markSessionRunning } from '../server/stateIntegrity.ts';
import type { LifecycleAuditEvent } from '../shared/contracts/lifecycleAudit.ts';

const home = process.argv[2];
if (!home?.startsWith('/private/tmp/zeroos-history-test-') || process.env.HOME !== home) {
  throw new Error('A disposable synthetic HOME is required.');
}
const state = path.join(home, '.zeroos');
await markSessionRunning('PRIVATE_HISTORY_SENTINEL');
const audit = createLifecycleAudit(async () => state);
const at = '2026-10-10T10:00:00.000Z';
const ids = { schemaVersion: 1 as const, eventId: 'a'.repeat(64), correlationId: 'b'.repeat(64), at, durationMs: 123 };
const events: LifecycleAuditEvent[] = [
  { at, capability: 'vision', action: 'load', outcome: 'failed', durationMs: 123,
    resident: null, message: 'PRIVATE_HISTORY_SENTINEL /private/owner/path' },
  { kind: 'model_control', at, capability: 'coding', action: 'unload', outcome: 'completed',
    durationMs: 0, resident: false, message: 'PRIVATE_HISTORY_SENTINEL' },
];
for (const failureKind of ['runtime_error', 'timeout', 'worker_channel', 'worker_exit'] as const) {
  for (const termination of ['not_applicable', 'unconfirmed', 'confirmed'] as const) {
    if ((failureKind === 'runtime_error') !== (termination === 'not_applicable') ||
        (failureKind === 'worker_exit' && termination !== 'confirmed')) continue;
    events.push({ ...ids, kind: 'image_inference_failure', source: 'LOCAL_IMAGE_RUNTIME',
      capability: 'image', outcome: 'failed', failureKind, termination });
  }
}
for (const artifact of ['unconfirmed', 'confirmed'] as const) {
  for (const verification of ['passed', 'failed', 'stale', 'not_run'] as const) {
    if (artifact === 'unconfirmed' && verification !== 'not_run') continue;
    events.push({ ...ids, kind: 'backup_operation', source: 'LOCAL_BACKUP_SERVICE',
      operation: 'backup', outcome: 'failed', artifact, verification });
  }
}
events.push({ ...ids, kind: 'backup_operation', source: 'LOCAL_BACKUP_SERVICE',
  operation: 'backup', outcome: 'succeeded', artifact: 'confirmed', verification: 'passed' });
for (const qualification of ['passed', 'degraded'] as const) {
  events.push({ ...ids, kind: 'temporary_restore_operation', source: 'LOCAL_BACKUP_SERVICE',
    operation: 'temporary_restore', outcome: 'succeeded', verification: 'passed', restoreInvocation: 'invoked', qualification });
}
for (const verification of ['passed', 'failed', 'not_run'] as const) {
  events.push({ ...ids, kind: 'temporary_restore_operation', source: 'LOCAL_BACKUP_SERVICE',
    operation: 'temporary_restore', outcome: 'failed', verification,
    restoreInvocation: verification === 'passed' ? 'invoked' : 'not_invoked', qualification: 'unconfirmed' });
}
for (const event of events) await audit.append(event);
await audit.flush();
const supervisor = await fs.readFile(fileURLToPath(new URL('../server/supervisor.ts', import.meta.url)), 'utf8');
const markers = [...supervisor.matchAll(/appendRecoveryLog\("(Supervisor (?:startup|shutdown) completed[^"\n]*)"\)/g)];
if (markers.length !== 2) throw new Error('Recovery producer marker authority changed.');
const append = createRecoveryLogAppender(() => state);
for (const marker of markers) await append(marker[1]);
await append('PRIVATE_HISTORY_SENTINEL /private/owner/path');
