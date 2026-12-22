import { lstatSync } from 'node:fs';
import { setVolumeSourceForTesting, type VolumeFacts, type VolumeSource } from './fsIdentity.js';

/** Injected volume facts for synthetic roots: real lstat dev/ino, configurable UUID and
 * eligibility. Simulated renumbering = a recorded dev from another boot. */
export const SIMULATED_UUID = '11111111-2222-4333-8444-555555555555';
export function simulateRootDataVolume(options: { uuid?: string; facts?: (path: string, base: VolumeFacts) => VolumeFacts | null } = {}) {
  const state = { uuid: options.uuid ?? SIMULATED_UUID };
  const source: VolumeSource = { facts: target => {
    try {
      const st = lstatSync(target);
      if (!st.isDirectory() || st.isSymbolicLink()) return null;
      const base: VolumeFacts = { dev: st.dev, ino: String(st.ino), owner: 0, flags: 0x1000, flagsExt: 1, apfs: true, systemDataMount: true, uuid: state.uuid };
      return options.facts ? options.facts(target, base) : base;
    } catch { return null; }
  } };
  setVolumeSourceForTesting(source);
  return { setUuid(uuid: string) { state.uuid = uuid; setVolumeSourceForTesting(source); }, reset() { setVolumeSourceForTesting(undefined); } };
}
/** A record captured in an earlier boot whose device number was different. */
export function renumbered<T extends { dev: number }>(record: T, delta = 2): T { return { ...record, dev: record.dev + delta }; }
export function renumberedRepository<T extends { device: number; commonDevice: number }>(record: T, delta = 2): T { return { ...record, device: record.device + delta, commonDevice: record.commonDevice + delta }; }
