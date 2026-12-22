import {nativeEffects,effectDescriptor,type EffectConfirmation} from './nativeEffects.js';
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { confirmEjectTargetAbsent, resolveEjectPlan, resolveProtectedPlacement } from './volumeSafety.js';

const execFileAsync = promisify(execFile);

export type VolumeKind = "internal" | "external" | "unknown";
export type VolumeState = "mounted" | "connected-unmounted";

export type VolumeInfo = {
  id: string;
  name: string;
  mountPoint: string | null;
  totalBytes: number | null;
  usedBytes: number | null;
  freeBytes: number | null;
  fileSystem: string | null;
  kind: VolumeKind;
  state: VolumeState;
};

export type VolumeInventory = {
  available: boolean;
  source: "diskutil" | "unavailable";
  volumes: VolumeInfo[];
  message: string | null;
};

export type VolumeEjectOutcome = {
  message: string;
  volume: VolumeInfo;
  inventory: VolumeInventory;
};

export type CommandRunner = (command: string, args: string[]) => Promise<string>;
export type VolumeInventoryOptions = { run?: CommandRunner; platform?: NodeJS.Platform };
export type VolumeEjectOptions = VolumeInventoryOptions & { dataRoot?: string; protectedPaths?: readonly string[]; confirmEffect?: EffectConfirmation; checkEffect?: () => Promise<void> };

type DiskKind = { id: string; kind: VolumeKind };

function parseSize(value: string | undefined): number | null {
  if (!value) return null;
  const match = value.trim().match(/^([\d.,]+)\s*(B|KB|MB|GB|TB|PB)$/i);
  if (!match) return null;
  const number = Number(match[1].replaceAll(",", ""));
  if (!Number.isFinite(number)) return null;
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const exponent = units.indexOf(match[2].toUpperCase());
  return exponent < 0 ? null : Math.round(number * 1024 ** exponent);
}

function field(output: string, name: string): string | undefined {
  const line = output.split("\n").find((candidate) => candidate.trimStart().startsWith(`${name}:`));
  return line?.slice(line.indexOf(":") + 1).trim() || undefined;
}

function usableFileSystem(value: string | undefined): string | null {
  const cleaned = value?.trim();
  if (!cleaned || /^(not applicable|none|unknown|\(null\)|no file system)$/i.test(cleaned)) return null;
  return cleaned;
}

export function parseDiskutilList(output: string): DiskKind[] {
  return output
    .split("\n")
    .map((line) => {
      const match = line.match(/^\/dev\/(disk\d+)\s+\(([^)]*)\):/i);
      if (!match) return null;
      const kind: VolumeKind = /external/i.test(match[2])
        ? "external"
        : /internal/i.test(match[2])
          ? "internal"
          : "unknown";
      return { id: match[1], kind } satisfies DiskKind;
    })
    .filter((item): item is DiskKind => item !== null);
}

function parseDf(output: string): { totalBytes: number; usedBytes: number; freeBytes: number; mountPoint: string } | null {
  const line = output
    .split("\n")
    .map((value) => value.trim())
    .find((value) => value.startsWith("/dev/") && /\s\d+%\s/.test(value));
  if (!line) return null;
  const match = line.match(/^\S+\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s+(.+)$/);
  if (!match) return null;
  const totalBytes = Number(match[1]) * 1024;
  const usedBytes = Number(match[2]) * 1024;
  const freeBytes = Number(match[3]) * 1024;
  return Number.isFinite(totalBytes) && Number.isFinite(usedBytes) && Number.isFinite(freeBytes)
    ? { totalBytes, usedBytes, freeBytes, mountPoint: match[4] }
    : null;
}

function parseInfo(
  id: string,
  output: string,
  kind: VolumeKind,
  usage: ReturnType<typeof parseDf>,
): VolumeInfo | null {
  const name = field(output, "Volume Name") ?? field(output, "Media Name");
  const mountField = field(output, "Mount Point");
  const reportedMount = mountField && (mountField === "/" || mountField.startsWith("/Volumes/")) ? mountField : null;
  const mountPoint = reportedMount ?? usage?.mountPoint ?? null;
  const mounted = /^yes$/i.test(field(output, "Mounted") ?? "") && Boolean(mountPoint);
  if (!name && !mountPoint) return null;
  if (mounted && mountPoint && mountPoint !== "/" && !mountPoint.startsWith("/Volumes/")) return null;
  const resolvedKind: VolumeKind = kind !== "unknown"
    ? kind
    : /external|removable/i.test(`${field(output, "Device Location") ?? ""} ${field(output, "Removable Media") ?? ""}`)
      ? "external"
      : "unknown";
  return {
    id,
    name: name ?? mountPoint ?? id,
    mountPoint,
    totalBytes: usage?.totalBytes ?? parseSize(field(output, "Disk Size")),
    usedBytes: usage?.usedBytes ?? null,
    freeBytes: usage?.freeBytes ?? null,
    fileSystem: usableFileSystem(field(output, "File System Personality") ?? field(output, "Type (Bundle)")),
    kind: resolvedKind,
    state: mounted ? "mounted" : "connected-unmounted",
  };
}

/** A volume shown in Storage's Attached volumes section. */
export function isAttachedUserVolume(volume: VolumeInfo): boolean {
  return volume.kind === "external"
    && volume.state === "mounted"
    && typeof volume.mountPoint === "string"
    && volume.mountPoint.startsWith("/Volumes/")
    && Boolean(volume.fileSystem);
}

async function defaultRunner(command: string, args: string[]): Promise<string> {
  const result = await execFileAsync(command, args, { encoding: "utf8", timeout: 4_000, maxBuffer: 2 * 1024 * 1024 });
  return result.stdout;
}

function baseDisk(device: string): string | null {
  const match = device.match(/\/(disk\d+)/i);
  return match?.[1] ?? null;
}

function expandPath(input: string): string {
  const trimmed = input.trim();
  const expanded = trimmed === "~"
    ? os.homedir()
    : trimmed.startsWith("~/")
      ? path.join(os.homedir(), trimmed.slice(2))
      : trimmed;
  return path.resolve(expanded);
}

function ejectFailure(error: unknown): Error {
  const value = error as { stderr?: unknown; message?: unknown } | undefined;
  const detail = typeof value?.stderr === "string" && value.stderr.trim()
    ? value.stderr.trim()
    : typeof value?.message === "string" && value.message.trim()
      ? value.message.trim()
      : "The drive was not ejected safely.";
  if (/busy|in use|resource busy|could not unmount/i.test(detail)) {
    return new Error("Couldn't eject the drive because it's still in use. Quit any app using it, then eject the drive again.");
  }
  return new Error("Couldn't eject the drive safely. Wait a moment, then eject the drive again.");
}

let ejectRun: Promise<VolumeEjectOutcome> | null = null;

export async function ejectVolume(volumeIdInput: string, options: VolumeEjectOptions = {}): Promise<VolumeEjectOutcome> {
  if (ejectRun) throw new Error("Another volume ejection is already in progress.");

  const task = (async () => {
    const platform = options.platform ?? process.platform;
    const run = options.run ?? defaultRunner;
    const volumeId = typeof volumeIdInput === "string" ? volumeIdInput.trim() : "";
    if (platform !== "darwin") throw new Error("Safe drive ejection isn't available on this computer.");
    if (!/^\/dev\/disk\d+(?:s\d+)?$/i.test(volumeId)) {
      throw new Error("The selected volume identifier is invalid.");
    }

    const inventory = await listVolumes({ platform, run });
    const volume = inventory.volumes.find((candidate) => candidate.id === volumeId);
    if (!volume || !isAttachedUserVolume(volume)) {
      throw new Error("Only a mounted external user volume can be ejected.");
    }
    if (!options.dataRoot || !options.protectedPaths) throw new Error('Protected-path resolution is unavailable; eject was refused.');
    const protectedPaths = [expandPath(options.dataRoot), ...options.protectedPaths.map(expandPath)];
    const firstPlan = await resolveEjectPlan(volume.id, volume.mountPoint!, run);
    const firstProtection = await resolveProtectedPlacement(protectedPaths, firstPlan, run);
    if (firstProtection.blocked) throw new Error(`Cannot eject ${volume.name}: a required zeroOS data, runtime, interpreter, or model path is on that drive. Move that data to another drive, or choose a different drive to eject.`);
    const descriptor=()=>effectDescriptor('storage.eject',firstPlan.target,
      `Eject ${volume.name} and all volumes on this drive.`,{volumeId,root:options.dataRoot,plan:firstPlan.fingerprint,protection:firstProtection.fingerprint});
    const permit=await nativeEffects.confirm(descriptor(),options.confirmEffect);
    await options.checkEffect?.();
    // Resolve topology and protected-path placement again immediately before the
    // fixed command. Stale browser IDs and changed links/devices never authorize.
    const currentPlan = await resolveEjectPlan(volume.id, volume.mountPoint!, run);
    const currentProtection = await resolveProtectedPlacement(protectedPaths, currentPlan, run);
    if (currentPlan.fingerprint !== firstPlan.fingerprint || currentProtection.fingerprint !== firstProtection.fingerprint) throw new Error('Disk topology or protected-path identity changed before eject; no command was run.');
    if (currentProtection.blocked) throw new Error(`Cannot eject ${volume.name}: a required zeroOS data, runtime, interpreter, or model path is on that drive. Move that data to another drive, or choose a different drive to eject.`);
    permit.consume(descriptor());
    try {
      await run("/usr/sbin/diskutil", ["eject", currentPlan.target]);
    } catch (error) {
      const failure = ejectFailure(error);
      console.warn("[volumes] diskutil eject failed:", error instanceof Error ? error.message : String(error));
      throw failure;
    }

    const refreshed = await listVolumes({ platform, run });
    if (!refreshed.available) throw new Error(`${volume.name} eject command completed, but the resulting volume inventory could not be confirmed. Do not retry automatically.`);
    if (!await confirmEjectTargetAbsent(currentPlan.target, run)) throw new Error(`${volume.name} eject command completed, but the drive is still reported as attached. Check the drive list. Do not retry automatically.`);
    return {
      message: `${volume.name} was ejected safely. It can now be disconnected.`,
      volume,
      inventory: refreshed,
    } satisfies VolumeEjectOutcome;
  })();

  ejectRun = task;
  try {
    return await task;
  } finally {
    if (ejectRun === task) ejectRun = null;
  }
}

export async function listVolumes(options: VolumeInventoryOptions = {}): Promise<VolumeInventory> {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? defaultRunner;
  if (platform !== "darwin") {
    return { available: false, source: "unavailable", volumes: [], message: "Drive information isn't available on this computer." };
  }

  try {
    const listOutput = await run("/usr/sbin/diskutil", ["list"]);
    const diskKinds = new Map(parseDiskutilList(listOutput).map((item) => [item.id, item.kind]));
    const dfOutput = await run("/bin/df", ["-kP"]);
    const devices = dfOutput
      .split("\n")
      .map((line) => line.trim().split(/\s+/)[0])
      .filter((device) => device.startsWith("/dev/"));
    const candidates = [...new Set(devices)];
    const volumes: VolumeInfo[] = [];
    for (const device of candidates) {
      const info = await run("/usr/sbin/diskutil", ["info", device]).catch(() => "");
      const usage = parseDf(await run("/bin/df", ["-kP", device]).catch(() => ""));
      const parsed = parseInfo(device, info, diskKinds.get(baseDisk(device) ?? "") ?? "unknown", usage);
      if (parsed) volumes.push(parsed);
    }

    for (const disk of parseDiskutilList(listOutput)) {
      if (volumes.some((volume) => baseDisk(volume.id) === disk.id)) continue;
      const info = await run("/usr/sbin/diskutil", ["info", `/dev/${disk.id}`]).catch(() => "");
      const parsed = parseInfo(`/dev/${disk.id}`, info, disk.kind, null);
      if (parsed) volumes.push(parsed);
    }

    return { available: true, source: "diskutil", volumes, message: null };
  } catch {
    return { available: false, source: "unavailable", volumes: [], message: "Supervisor could not read drive information on this computer. Reconnect the drive, then try again." };
  }
}
