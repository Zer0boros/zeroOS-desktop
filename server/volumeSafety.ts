import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

export type SafetyCommandRunner = (command: string, args: string[]) => Promise<string>;

type ListedDevice = {
  id: string;
  parent: string;
  kind: 'internal' | 'external' | 'unknown';
  physical: boolean;
};

type ApfsContainer = { physicalStores: Set<string>; volumes: Set<string> };

export type EjectPlan = {
  target: string;
  selectedId: string;
  selectedMount: string;
  affectedIds: string[];
  affectedMounts: string[];
  deviceToPhysical: Record<string, string>;
  fingerprint: string;
};

export type ProtectedPlacement = {
  blocked: { protectedPath: string; device: string } | null;
  fingerprint: string;
};

function bounded(output: string, label: string) {
  if (typeof output !== 'string' || output.length > 2 * 1024 * 1024) throw new Error(`${label} topology output is unavailable or too large.`);
  return output.replaceAll('\r\n', '\n').trimEnd();
}

function field(output: string, name: string): string | undefined {
  const line = output.split('\n').find(candidate => candidate.trimStart().startsWith(`${name}:`));
  return line?.slice(line.indexOf(':') + 1).trim() || undefined;
}

function deviceId(value: string | undefined): string | null {
  if (!value) return null;
  const cleaned = value.replace(/^\/dev\//, '').trim();
  return /^disk\d+(?:s\d+)*$/i.test(cleaned) ? cleaned.toLowerCase() : null;
}

function wholeId(value: string): string | null {
  return deviceId(value)?.match(/^disk\d+/i)?.[0].toLowerCase() ?? null;
}

function parseList(output: string) {
  const records = new Map<string, ListedDevice>();
  let parent = '';
  for (const line of output.split('\n')) {
    const header = line.match(/^\/dev\/(disk\d+)\s+\(([^)]*)\):/i);
    if (header) {
      parent = header[1].toLowerCase();
      const detail = header[2];
      records.set(parent, {
        id: parent,
        parent,
        kind: /external/i.test(detail) ? 'external' : /internal/i.test(detail) ? 'internal' : 'unknown',
        physical: /physical/i.test(detail),
      });
      continue;
    }
    const child = line.match(/\b(disk\d+(?:s\d+)+)\s*$/i)?.[1]?.toLowerCase();
    if (child && parent) records.set(child, { id: child, parent, kind: records.get(parent)?.kind ?? 'unknown', physical: false });
  }
  if (!records.size) throw new Error('The drive layout could not be read safely, so nothing was ejected. Reconnect the drive, then eject the drive again.');
  return records;
}

function parseApfs(output: string) {
  if (/No APFS Containers found/i.test(output)) return new Map<string, ApfsContainer>();
  const containers = new Map<string, ApfsContainer>();
  let current = '';
  const get = (id: string) => {
    const found = containers.get(id) ?? { physicalStores: new Set<string>(), volumes: new Set<string>() };
    containers.set(id, found);
    return found;
  };
  for (const line of output.split('\n')) {
    const reference = line.match(/(?:Container Reference:|\bContainer)\s*(disk\d+)\b/i)?.[1]?.toLowerCase();
    if (reference) { current = reference; get(current); }
    if (!current) continue;
    const store = line.match(/(?:APFS Physical Store Disk:|Physical Store)\s*(disk\d+(?:s\d+)*)\b/i)?.[1]?.toLowerCase();
    if (store) get(current).physicalStores.add(store);
    const volume = line.match(/APFS Volume Disk(?: \(Role\))?:\s*(disk\d+(?:s\d+)*)\b/i)?.[1]?.toLowerCase();
    if (volume) get(current).volumes.add(volume);
  }
  if (/APFS Container/i.test(output) && !containers.size) throw new Error('APFS topology could not be parsed safely.');
  return containers;
}

function physicalCandidates(id: string, listed: Map<string, ListedDevice>, apfs: Map<string, ApfsContainer>, fallback?: string) {
  const fromContainer = (container: string) => [...(apfs.get(container)?.physicalStores ?? [])].map(store => wholeId(store)).filter((value): value is string => Boolean(value));
  if (apfs.has(id)) return [...new Set(fromContainer(id))];
  for (const [container, topology] of apfs) if (topology.volumes.has(id)) return [...new Set(fromContainer(container))];
  const record = listed.get(id);
  if (record?.physical) return [record.id];
  if (record?.parent) {
    const stores = fromContainer(record.parent);
    if (stores.length) return [...new Set(stores)];
    return [record.parent];
  }
  const parent = deviceId(fallback);
  if (!parent) return [];
  const stores = fromContainer(parent);
  return stores.length ? [...new Set(stores)] : [parent];
}

async function diskInfo(run: SafetyCommandRunner, id: string) {
  const output = bounded(await run('/usr/sbin/diskutil', ['info', `/dev/${id}`]), `diskutil info ${id}`);
  if (deviceId(field(output, 'Device Identifier')) !== id) throw new Error(`Device identity for ${id} could not be verified.`);
  return output;
}

function hash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export async function resolveEjectPlan(selectedInput: string, selectedMount: string, run: SafetyCommandRunner): Promise<EjectPlan> {
  const selectedId = deviceId(selectedInput);
  if (!selectedId || typeof selectedMount !== 'string' || !selectedMount.startsWith('/Volumes/')) throw new Error('The selected volume identity is invalid.');
  const listOutput = bounded(await run('/usr/sbin/diskutil', ['list']), 'diskutil list');
  const apfsOutput = bounded(await run('/usr/sbin/diskutil', ['apfs', 'list']), 'diskutil apfs list');
  const listed = parseList(listOutput);
  const apfs = parseApfs(apfsOutput);
  const selectedInfo = await diskInfo(run, selectedId);
  const reportedWhole = deviceId(field(selectedInfo, 'Part of Whole'));
  const reportedContainer = deviceId(field(selectedInfo, 'APFS Container Reference'));
  if (reportedContainer && !apfs.has(reportedContainer)) throw new Error('The selected APFS container is missing from current topology.');
  const candidates = physicalCandidates(selectedId, listed, apfs, reportedWhole ?? undefined);
  if (candidates.length !== 1) throw new Error('The selected volume does not resolve to one supported physical disk.');
  const physical = candidates[0];
  const physicalRecord = listed.get(physical);
  if (!physicalRecord?.physical || physicalRecord.kind !== 'external') throw new Error('The eject target is not one verified external physical disk.');
  const selectedLocation = field(selectedInfo, 'Device Location');
  const actualMount = field(selectedInfo, 'Mount Point');
  const selectedUuid = field(selectedInfo, 'Volume UUID') ?? field(selectedInfo, 'Disk / Partition UUID') ?? field(selectedInfo, 'Media UUID');
  if (!/^external$/i.test(selectedLocation ?? '') || field(selectedInfo, 'Mounted')?.toLowerCase() !== 'yes' || actualMount !== selectedMount || !selectedUuid) throw new Error('The selected volume identity or mount changed before eject.');

  const deviceToPhysical: Record<string, string> = {};
  const affected = new Set<string>();
  for (const id of listed.keys()) {
    const owners = physicalCandidates(id, listed, apfs);
    if (owners.length === 1) deviceToPhysical[id] = owners[0];
    else if (owners.length > 1) deviceToPhysical[id] = 'unsupported';
    if (owners.includes(physical)) {
      if (owners.length !== 1) throw new Error('The eject footprint uses an unsupported multi-store topology.');
      affected.add(id);
    }
  }
  affected.add(selectedId);
  affected.add(physical);
  if (!affected.has(selectedId)) throw new Error('The selected volume is missing from the eject footprint.');

  const identities: Record<string, string> = {};
  const mounts = new Set<string>();
  for (const id of [...affected].sort()) {
    const output = id === selectedId ? selectedInfo : await diskInfo(run, id);
    identities[id] = output;
    if (field(output, 'Mounted')?.toLowerCase() === 'yes') {
      const mount = field(output, 'Mount Point');
      if (!mount || (mount !== '/' && !mount.startsWith('/Volumes/'))) throw new Error(`Drive ${id} is mounted in an unsupported location; nothing was ejected. Reconnect the drive, then eject the drive again.`);
      mounts.add(mount);
    }
  }
  const physicalInfo = identities[physical];
  if (!physicalInfo || field(physicalInfo, 'Whole')?.toLowerCase() !== 'yes' || !/^external$/i.test(field(physicalInfo, 'Device Location') ?? '')) throw new Error('The physical eject target identity is incomplete.');
  const affectedIds = [...affected].sort();
  const affectedMounts = [...mounts].sort();
  return {
    target: `/dev/${physical}`,
    selectedId,
    selectedMount,
    affectedIds,
    affectedMounts,
    deviceToPhysical,
    fingerprint: hash({ selectedId, selectedMount, physical, listOutput, apfsOutput, identities, affectedIds, affectedMounts }),
  };
}

async function existingPathProbes(input: string) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('A protected path is unavailable.');
  const trimmed = input.trim();
  const absolute = path.resolve(trimmed === '~' ? os.homedir() : trimmed.startsWith('~/') ? path.join(os.homedir(), trimmed.slice(2)) : trimmed);
  const probes = new Set<string>();
  const root = path.parse(absolute).root;
  let cursor = root;
  for (const part of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    try {
      const stat = await fs.lstat(cursor);
      if (stat.isSymbolicLink()) {
        probes.add(path.dirname(cursor));
        probes.add(await fs.realpath(cursor));
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      break;
    }
  }
  let nearest = absolute;
  for (;;) {
    try { await fs.lstat(nearest); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(nearest);
      if (parent === nearest) throw new Error(`Protected path ${absolute} has no resolvable ancestor.`);
      nearest = parent;
    }
  }
  probes.add(nearest);
  probes.add(await fs.realpath(nearest));
  return { absolute, probes: [...probes].sort() };
}

async function deviceForPath(run: SafetyCommandRunner, probe: string) {
  const output = bounded(await run('/bin/df', ['-kP', probe]), `df ${probe}`);
  const rows = output.split('\n').map(line => line.trim()).filter(line => line.startsWith('/dev/'));
  if (rows.length !== 1) throw new Error(`Could not tell which drive holds the protected path ${probe}; nothing was ejected. Reconnect the drive, then eject the drive again.`);
  const device = deviceId(rows[0].split(/\s+/)[0]);
  if (!device) throw new Error(`The protected path ${probe} is on an unsupported drive; nothing was ejected. Choose a different external drive to eject.`);
  return device;
}

function inside(candidate: string, mount: string) {
  const value = path.resolve(candidate);
  const root = path.resolve(mount);
  return value === root || value.startsWith(root + path.sep);
}

export async function resolveProtectedPlacement(paths: readonly string[], plan: EjectPlan, run: SafetyCommandRunner): Promise<ProtectedPlacement> {
  if (!Array.isArray(paths) || !paths.length) throw new Error('Protected-path resolution is unavailable.');
  const placements: { path: string; probes: { path: string; device: string; physical: string }[] }[] = [];
  let blocked: ProtectedPlacement['blocked'] = null;
  const target = plan.target.replace('/dev/', '');
  for (const protectedPath of paths) {
    const resolved = await existingPathProbes(protectedPath);
    if (plan.affectedMounts.some(mount => inside(resolved.absolute, mount))) blocked ??= { protectedPath: resolved.absolute, device: 'mount' };
    const probes = [];
    for (const probe of resolved.probes) {
      const device = await deviceForPath(run, probe);
      const physical = plan.deviceToPhysical[device];
      if (!physical || physical === 'unsupported') throw new Error(`Could not match the protected path ${resolved.absolute} to one drive; nothing was ejected. Reconnect the drive, then eject the drive again.`);
      if (physical === target) blocked ??= { protectedPath: resolved.absolute, device: `/dev/${device}` };
      probes.push({ path: probe, device, physical });
    }
    placements.push({ path: resolved.absolute, probes });
  }
  return { blocked, fingerprint: hash(placements) };
}

export async function confirmEjectTargetAbsent(targetInput: string, run: SafetyCommandRunner) {
  const target = deviceId(targetInput);
  if (!target || target !== wholeId(target)) throw new Error('The physical eject target identity is invalid.');
  const listOutput = bounded(await run('/usr/sbin/diskutil', ['list']), 'post-eject diskutil list');
  return !parseList(listOutput).has(target);
}
