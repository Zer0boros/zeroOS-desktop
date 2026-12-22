/** Closed local diagnostic values. No paths, arbitrary messages or commands. */
export const INSTALLATION_DIAGNOSTICS_PATH = '/diagnostics/installation';
export const INSTALLATION_STATES = [
  'prepared', 'publishing', 'checking-startup', 'committed', 'rolling-back',
  'rolled-back', 'rollback-incomplete', 'preparation-failed', 'restoring-apps', 'apps-restored',
] as const;
export const INSTALLATION_FAILURES = [
  'preparation', 'publication', 'interrupted', 'startup-failed', 'startup-unhealthy',
  'startup-timeout', 'startup-interrupted', 'selection-changed',
] as const;
export const INSTALLATION_STEPS = [
  'prepare', 'retain-controller', 'retain-viewer', 'retain-zvid', 'publish-inventory',
  'publish-runtime', 'publish-viewer', 'publish-zvid', 'publish-controller', 'startup-check',
] as const;
export const DIAGNOSTIC_LIFECYCLES = ['off', 'starting', 'ready', 'active', 'stopping', 'startup_failed', 'recovery'] as const;

const OMLX_STATUSES = ['unavailable', 'stopped', 'starting', 'ready', 'backoff', 'retiring', 'retirement-unconfirmed'] as const;

export type InstallationEvent = {
  state: typeof INSTALLATION_STATES[number];
  step: typeof INSTALLATION_STEPS[number];
  failure: typeof INSTALLATION_FAILURES[number] | null;
  reversed: number;
};
export type InstallationDiagnostics = {
  version: 1;
  lifecycle: typeof DIAGNOSTIC_LIFECYCLES[number];
  startupErrors: number;
  models: { chat: boolean; codingService: typeof OMLX_STATUSES[number]; vision: boolean | null; image: boolean | null };
  replies: { failed: number; saveFailed: number; interrupted: number };
  recoveryLog: {errors:number; warnings:number} | null;
  history: 'available' | 'unavailable';
  events: InstallationEvent[];
};

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Diagnostic response is invalid.');
  return value as Record<string, unknown>;
}
function oneOf<T extends string>(value: unknown, values: readonly T[]): T {
  if (typeof value !== 'string' || !values.includes(value as T)) throw Error('Diagnostic response is invalid.');
  return value as T;
}
function count(value: unknown, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > maximum) throw Error('Diagnostic response is invalid.');
  return value;
}
function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw Error('Diagnostic response is invalid.');
  return value;
}

/** Project known fields again at the presentation boundary. */
export function parseInstallationDiagnostics(value: unknown): InstallationDiagnostics {
  const result = record(value), models = record(result.models), replies = record(result.replies);
  const log = result.recoveryLog===null?null:record(result.recoveryLog);
  const history = oneOf(result.history, ['available', 'unavailable'] as const);
  if (result.version !== 1 || !Array.isArray(result.events) || result.events.length > 8 ||
      (history === 'unavailable' && result.events.length !== 0)) throw Error('Diagnostic response is invalid.');
  return {
    version: 1, lifecycle: oneOf(result.lifecycle, DIAGNOSTIC_LIFECYCLES), startupErrors: count(result.startupErrors, 64),
    models: {chat:flag(models.chat), codingService:oneOf(models.codingService, OMLX_STATUSES), vision:models.vision===null?null:flag(models.vision),
      image:models.image===null?null:flag(models.image)},
    replies: {failed:count(replies.failed,4096), saveFailed:count(replies.saveFailed,4096), interrupted:count(replies.interrupted,4096)},
    recoveryLog:log===null?null:{errors:count(log.errors,32768),warnings:count(log.warnings,32768)},
    history,
    events: result.events.map(value => {
      const event = record(value);
      return {state:oneOf(event.state, INSTALLATION_STATES), step:oneOf(event.step, INSTALLATION_STEPS),
        failure:event.failure===null?null:oneOf(event.failure, INSTALLATION_FAILURES), reversed:count(event.reversed,8)};
    }),
  };
}
