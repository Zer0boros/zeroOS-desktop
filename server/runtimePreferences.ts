import {lstatSync, realpathSync} from 'node:fs';
import {readOwnedSettingsFile} from './ownedSettingsFile.js';
import { mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as configuration from './config.js';
import * as storeIO from './lifecycleStoreIO.js';
import {
  defaultRamLimits, RAM_LIMIT_KEYS, type RamLimits, type ParallelRepliesMode,
  type RuntimePreferencesView, type RamLimitKey,
} from '../shared/contracts/runtimePreferences.js';

const FILE = 'runtime-preferences.json';
const MAX_BYTES = 4096;
const GIB = 1024 ** 3;
const HEADROOM_KEYS = ['emergencyReserveGb', 'highHeadroomGb', 'optionalLoadHeadroomGb'] as const;

type Preferences = {
  // `enabled` is the legacy a12937f/161fbae RAM policy switch. It is read only for migration and never written again.
  ram?: { adaptive?: boolean; enabled?: boolean; thresholdShares?: Partial<Record<RamLimitKey, number>> };
  imageIdleUnloadEnabled?: boolean;
};
/** 69191 R2: a key written by a12937f/161fbae builds. Read-time migration ignores its value (any saved mode resolves
 *  to Automatic) and the next write drops it; every other saved setting is kept. */
const LEGACY_PARALLEL_REPLIES = 'parallelReplies';

export class RuntimePreferenceError extends Error {}

export function parseParallelRepliesMode(setting: string | undefined): ParallelRepliesMode | undefined {
  const mode = setting?.trim().toLowerCase();
  if (mode === undefined) return undefined;
  if (mode === 'auto') return 'auto';
  return mode === 'serial' || mode === '1' ? 'serial' : 'off';
}

function ownRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !keys.includes(key))) {
    throw new RuntimePreferenceError('Choose a valid runtime setting.');
  }
  return value as Record<string, unknown>;
}

function limitsFromShares(totalGb: number, shares: NonNullable<Preferences['ram']>['thresholdShares']): RamLimits {
  const limits = defaultRamLimits(totalGb);
  if (!shares) return limits;
  for (const key of RAM_LIMIT_KEYS) {
    const share = shares[key];
    if (share !== undefined) limits[key] = Math.round(share * totalGb * 100) / 100;
  }
  // Leave saved limits intact when the default table or the installed RAM changes.
  // Bound inherited headroom by neighboring enabled settings to preserve their order.
  let minimum = 0;
  for (const [index, key] of HEADROOM_KEYS.entries()) {
    if (shares[key] === undefined) {
      const nextOverride = HEADROOM_KEYS.slice(index + 1).find(next => shares[next] !== undefined && limits[next] > 0);
      const maximum = nextOverride ? limits[nextOverride] : Infinity;
      limits[key] = Math.max(minimum, Math.min(maximum, limits[key]));
    }
    if (limits[key] > 0) minimum = limits[key];
  }
  return limits;
}

/** A saved value counts as custom when it resolves to something other than this Mac's default (zero included). */
function hasCustomShares(totalGb: number, shares: NonNullable<Preferences['ram']>['thresholdShares']): boolean {
  if (!shares) return false;
  const defaults = defaultRamLimits(totalGb);
  return RAM_LIMIT_KEYS.some(key => shares[key] !== undefined && Math.round(shares[key]! * totalGb * 100) / 100 !== defaults[key]);
}

/** 69191 migration (read time, no rewrite): an explicit choice wins; a legacy policy-off or any custom value means
 *  Manual with the saved values kept exactly; everything else is Adaptive. */
export function resolveAdaptive(totalGb: number, ram: Preferences['ram']): boolean {
  if (typeof ram?.adaptive === 'boolean') return ram.adaptive;
  if (ram?.enabled === false) return false;
  return !hasCustomShares(totalGb, ram?.thresholdShares);
}

/** The persisted RAM shape after any write: explicit `adaptive`, saved shares kept, legacy `enabled` dropped. */
function materializeRam(totalGb: number, ram: Preferences['ram']): NonNullable<Preferences['ram']> {
  return {adaptive: resolveAdaptive(totalGb, ram), ...(ram?.thresholdShares ? {thresholdShares: ram.thresholdShares} : {})};
}

function validateHeadroomOrder(limits: RamLimits) {
  const enabledHeadroom = HEADROOM_KEYS.map(key => limits[key]).filter(limit => limit > 0);
  if (enabledHeadroom.some((limit, index) => index > 0 && enabledHeadroom[index - 1] > limit)) {
    throw new RuntimePreferenceError('Set these limits in increasing order: Always keep free, then Pause extra work below, then Free memory for extra models.');
  }
}

function decode(value: unknown, totalGb: number): Preferences {
  const input = ownRecord(value, ['ram', LEGACY_PARALLEL_REPLIES, 'imageIdleUnloadEnabled']);
  const result: Preferences = {};
  if (Object.hasOwn(input, 'ram')) {
    const ram = ownRecord(input.ram, ['adaptive', 'enabled', 'thresholdShares']);
    result.ram = {};
    if (Object.hasOwn(ram, 'adaptive')) {
      if (typeof ram.adaptive !== 'boolean') throw new RuntimePreferenceError('Saved RAM limits are invalid.');
      result.ram.adaptive = ram.adaptive;
    }
    if (Object.hasOwn(ram, 'enabled')) {
      if (typeof ram.enabled !== 'boolean') throw new RuntimePreferenceError('Saved RAM limits are invalid.');
      result.ram.enabled = ram.enabled;
    }
    if (Object.hasOwn(ram, 'thresholdShares')) {
      const supplied = ownRecord(ram.thresholdShares, RAM_LIMIT_KEYS);
      const thresholdShares: Partial<Record<RamLimitKey, number>> = {};
      for (const key of RAM_LIMIT_KEYS) {
        if (!Object.hasOwn(supplied, key)) continue;
        const share = supplied[key];
        if (typeof share !== 'number' || !Number.isFinite(share) || share < 0 || share > 1) {
          throw new RuntimePreferenceError('Saved RAM limits are invalid.');
        }
        thresholdShares[key] = share;
      }
      result.ram.thresholdShares = thresholdShares;
    }
  }
  if (Object.hasOwn(input, 'imageIdleUnloadEnabled')) {
    if (typeof input.imageIdleUnloadEnabled !== 'boolean') {
      throw new RuntimePreferenceError('Choose whether to unload the idle image model.');
    }
    result.imageIdleUnloadEnabled = input.imageIdleUnloadEnabled;
  }
  validateHeadroomOrder(limitsFromShares(totalGb, result.ram?.thresholdShares));
  return result;
}

export function createRuntimePreferences({
  directory = () => path.dirname(configuration.configFilePath()),
  totalMemory = os.totalmem,
}: {directory?: () => string; totalMemory?: () => number} = {}) {
  const totalGb = totalMemory() / GIB;
  const defaults = defaultRamLimits(totalGb);
  const listeners = new Set<(view: RuntimePreferencesView) => void>();
  let writer: Promise<unknown> = Promise.resolve();

  function view(preferences: Preferences): RuntimePreferencesView {
    const adaptive = resolveAdaptive(totalGb, preferences.ram);
    return {
      ram: {totalGb, adaptive, limits: adaptive ? {...defaults} : limitsFromShares(totalGb, preferences.ram?.thresholdShares),
        defaults: {...defaults}},
      imageIdleUnloadEnabled: preferences.imageIdleUnloadEnabled ?? true,
    };
  }

  let cached = view({});

  function read() {
    try {
      const root = directory();
      const raw = readOwnedSettingsFile(root, FILE, MAX_BYTES);
      return {root, raw, preferences: raw === null ? {} : decode(JSON.parse(raw), totalGb)};
    } catch {
      throw new RuntimePreferenceError('Runtime settings are unavailable.');
    }
  }

  return {
    cached: () => structuredClone(cached),
    async get() {
      try {
        cached = view(read().preferences);
        return structuredClone(cached);
      } catch (error) {
        cached = view({});
        throw error;
      }
    },
    update(input: unknown, check: () => void) {
      const pending = writer.then(async () => {
        check();
        if (input && typeof input === 'object' && Object.hasOwn(input, LEGACY_PARALLEL_REPLIES)) {
          throw new RuntimePreferenceError('Parallel replies are automatic and can’t be changed here.');
        }
        const patch = ownRecord(input, ['ram', 'imageIdleUnloadEnabled']);
        if (Object.keys(patch).length !== 1) throw new RuntimePreferenceError('Change one runtime setting at a time.');
        const {root, raw, preferences} = read();
        const next = {...preferences, ...patch};
        if (Object.hasOwn(patch, 'ram')) {
          const ram = ownRecord(patch.ram, ['adaptive', 'thresholds']);
          if (Object.keys(ram).length !== 1) throw new RuntimePreferenceError('Choose a RAM setting to change.');
          const settings = materializeRam(totalGb, preferences.ram);
          const thresholds = ram.thresholds;
          const thresholdShares = {...preferences.ram?.thresholdShares};
          if (Object.hasOwn(ram, 'adaptive')) {
            if (typeof ram.adaptive !== 'boolean') throw new RuntimePreferenceError('Choose whether RAM limits are adaptive.');
            settings.adaptive = ram.adaptive;
          } else if (thresholds === null) {
            // Restore defaults: forget the Manual values and return to Adaptive.
            delete settings.thresholdShares;
            settings.adaptive = true;
          } else {
            if (settings.adaptive) throw new RuntimePreferenceError('Turn off Adaptive RAM limits to set your own values.');
            const values = ownRecord(thresholds, RAM_LIMIT_KEYS);
            const proposedLimits = limitsFromShares(totalGb, preferences.ram?.thresholdShares);
            for (const key of RAM_LIMIT_KEYS) {
              if (!Object.hasOwn(values, key)) continue;
              const amount = values[key];
              if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > totalGb) {
                throw new RuntimePreferenceError('Enter RAM limits between 0 and this computer’s installed memory.');
              }
              thresholdShares[key] = amount / totalGb;
              proposedLimits[key] = Math.round(amount * 100) / 100;
            }
            validateHeadroomOrder(proposedLimits);
            settings.thresholdShares = thresholdShares;
          }
          next.ram = settings;
        }
        if (next.ram) next.ram = materializeRam(totalGb, next.ram);
        const normalized = decode(next, totalGb);
        const bytes = JSON.stringify(normalized) + '\n';
        check();
        const parent = path.dirname(root);
        if (realpathSync(parent) !== parent) throw new RuntimePreferenceError('Runtime settings are unavailable.');
        await mkdir(root, {mode:0o700}).catch(error => {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        });
        if (readOwnedSettingsFile(root, FILE, MAX_BYTES) !== raw || realpathSync(root) !== root) throw new RuntimePreferenceError('Runtime settings have changed. Try again.');
        const rootStat = lstatSync(root);
        await storeIO.durableWriteChecked(root, FILE, bytes, raw, () => {
          check();
          const current = lstatSync(root);
          if (current.dev !== rootStat.dev || current.ino !== rootStat.ino || readOwnedSettingsFile(root, FILE, MAX_BYTES) !== raw) {
            throw new RuntimePreferenceError('Runtime settings have changed. Try again.');
          }
        });
        cached = view(normalized);
        for (const listener of listeners) {
          try { listener(structuredClone(cached)); } catch { /* Settings publication is already durable. */ }
        }
        return structuredClone(cached);
      });
      writer = pending.catch(() => undefined);
      return pending;
    },
    subscribe(listener: (view: RuntimePreferencesView) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

// Device defaults are available immediately. The selected server configuration is read lazily.
const store = createRuntimePreferences();
export const getRuntimePreferences = store.get;
export const getCachedRuntimePreferences = store.cached;
export const updateRuntimePreferences = store.update;
export const onRuntimePreferencesChanged = store.subscribe;
