import { isDeepStrictEqual } from 'node:util';
import type { BuildRun } from './codingBuild.js';

export type RevokedRunDisposition = { previous: BuildRun; settled: BuildRun };

/** Called only with the executor's private, authenticated foreground result.
 * The seal is verified inside the executor. Its digest can cross the terminal
 * task boundary, but project output and the original check result cannot. */
export function confirmedRevokedRun(previous: BuildRun, native: BuildRun): RevokedRunDisposition | undefined {
  const { state, settledAt, result, ...identity } = native;
  if (state !== 'settled' || typeof settledAt !== 'number' || !Number.isSafeInteger(settledAt) || settledAt < previous.at ||
      !identity.bootstrap || identity.group !== identity.bootstrap.pid || identity.cleanup || identity.releasedAt !== undefined ||
      result?.settlement !== 'confirmed_foreground' || result.status === 'unknown' || result.status === 'not_started' || !/^[a-f0-9]{64}$/.test(result.receiptSha ?? '') ||
      !isDeepStrictEqual(previous, { ...identity, state: 'running' })) return;
  const settled: BuildRun = { ...previous, state, settledAt, result: {
    status: result.status === 'cancelled' ? 'cancelled' : 'unavailable',
    settlement: 'confirmed_foreground', receiptSha: result.receiptSha, durationMs: result.durationMs,
    exitCode: null, exitSignal: null, stdout: '', stderr: '',
  } };
  return { previous, settled };
}
