import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { confirmedCommand as execFileAsync } from "./confirmedCommand.js";
import { ordinaryOperations } from "./ordinaryOperations.js";
import { acquireDataRootMutation } from "./dataRoot.js";

import { readConfig, type ZeroOSConfig } from "./config.js";
import { listVolumes, isAttachedUserVolume, type CommandRunner as VolumeCommandRunner, type VolumeInventory } from "./volumes.js";
import { backup } from "./backup.js";
import { readSmartctl, type SmartctlReading, type SmartTemperatureSensor } from "./smartctl.js";

const HISTORY_LIMIT = 720;
const EVENT_LIMIT = 80;
const SAMPLE_INTERVAL_MS = 15_000;
const SMART_SAMPLE_INTERVAL_MS = 30_000;
const STALE_COUNTER_MS = 120_000;

export type StorageHealth = "verified" | "reported" | "unavailable";
export type StorageTemperatureState = "available" | "provider-unavailable" | "not-exposed" | "unavailable";

export type StorageTemperatureSensor = SmartTemperatureSensor;

export type StorageTelemetrySample = {
  at: string;
  readBytesPerSec: number | null;
  writeBytesPerSec: number | null;
  temperatureC: number | null;
  temperatureState: StorageTemperatureState;
  health: StorageHealth;
};

export type StorageBackupEvent = {
  at: string;
  state: "started" | "completed" | "failed";
  backupName: string | null;
  startTemperatureC?: number | null;
  averageTemperatureC?: number | null;
  peakTemperatureC?: number | null;
  peakReadBytesPerSec?: number | null;
  peakWriteBytesPerSec?: number | null;
  durationSeconds?: number | null;
};

export type StorageTelemetrySummary = {
  peakTemperatureC: number | null;
  averageTemperatureC: number | null;
  peakReadBytesPerSec: number | null;
  peakWriteBytesPerSec: number | null;
};

export type StorageTelemetryDevice = {
  id: string;
  volumeId: string;
  name: string;
  mountPoint: string;
  fileSystem: string;
  health: StorageHealth;
  temperatureC: number | null;
  temperatureState: StorageTemperatureState;
  sensors: StorageTemperatureSensor[];
  sessionMinTemperatureC: number | null;
  sessionMaxTemperatureC: number | null;
  driveReportedMinTemperatureC: number | null;
  driveReportedMaxTemperatureC: number | null;
  criticalWarning: number | null;
  availableSparePct: number | null;
  percentageUsed: number | null;
  mediaDataIntegrityErrors: number | null;
  unsafeShutdowns: number | null;
  powerOnHours: number | null;
  readBytesPerSec: number | null;
  writeBytesPerSec: number | null;
  history: StorageTelemetrySample[];
  summary: StorageTelemetrySummary;
};

export type StorageTelemetryStatus = {
  available: boolean;
  source: "ioreg+diskutil" | "unavailable";
  persistence: "disk" | "memory";
  stateFile: string | null;
  sampleIntervalMs: number;
  historyLimit: number;
  devices: StorageTelemetryDevice[];
  backupEvents: StorageBackupEvent[];
  backupSummary: {
    durationSeconds: number | null;
    startTemperatureC?: number | null;
    averageTemperatureC?: number | null;
    peakTemperatureC?: number | null;
    peakReadBytesPerSec?: number | null;
    peakWriteBytesPerSec?: number | null;
  };
  message: string | null;
};

type Counter = { read: number; write: number };
type Previous = Counter & { at: number };
type StoredDevice = StorageTelemetryDevice;
type StoredState = { devices: Record<string, StoredDevice>; backupEvents: StorageBackupEvent[] };

export type StorageTelemetryOptions = {
  run?: VolumeCommandRunner;
  platform?: NodeJS.Platform;
  resolveConfig?: () => Promise<ZeroOSConfig>;
  stateFile?: string;
  now?: () => Date;
  historyLimit?: number;
  sampleIntervalMs?: number;
  volumeInventory?: () => Promise<VolumeInventory>;
  backupStatus?: () => ReturnType<typeof backup.peek>;
  smartctlReader?: (device: string) => Promise<SmartctlReading>;
};

function numberField(output: string, label: string): number | null {
  const match = output.match(new RegExp(`\\"${label}\\"\\s*=\\s*(\\d+)`));
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : null;
}

/** Parse cumulative bytes from IOBlockStorageDriver entries, keyed by BSD disk ID. */
export function parseIoregCounters(output: string): Map<string, Counter> {
  const counters = new Map<string, Counter>();
  const blocks = output.split(/\+-o IOBlockStorageDriver/).slice(1);
  for (const block of blocks) {
    const end = block.search(/\n\s*\+-o IOBlockStorageDriver/);
    const entry = end >= 0 ? block.slice(0, end) : block;
    const id = entry.match(/\"BSD Name\"\s*=\s*\"(disk\d+)\"/)?.[1];
    const read = numberField(entry, "Bytes \\(Read\\)") ?? numberField(entry, "Bytes (Read)");
    const write = numberField(entry, "Bytes \\(Write\\)") ?? numberField(entry, "Bytes (Write)");
    if (id && read !== null && write !== null) counters.set(id, { read, write });
  }
  return counters;
}

function field(output: string, name: string): string | null {
  const line = output.split("\n").find((candidate) => candidate.trimStart().startsWith(`${name}:`));
  return line ? line.slice(line.indexOf(":") + 1).trim() || null : null;
}

export function parseDiskHealth(output: string): { health: StorageHealth; temperatureC: number | null } {
  const smart = field(output, "SMART Status");
  const temperatureText = field(output, "Temperature") ?? field(output, "SMART Temperature");
  const temperatureC = temperatureText ? Number(temperatureText.match(/-?\d+(?:\.\d+)?/)?.[0] ?? "") : NaN;
  return {
    health: smart ? (/verified/i.test(smart) ? "verified" : "reported") : "unavailable",
    temperatureC: Number.isFinite(temperatureC) ? temperatureC : null,
  };
}

function safeState(value: unknown, historyLimit: number): StoredState {
  if (!value || typeof value !== "object") return { devices: {}, backupEvents: [] };
  const item = value as Partial<StoredState>;
  const devices: Record<string, StoredDevice> = {};
  if (item.devices && typeof item.devices === "object") {
    for (const [id, raw] of Object.entries(item.devices as Record<string, unknown>)) {
      if (!raw || typeof raw !== "object") continue;
      const candidate = raw as Partial<StoredDevice>;
      if (typeof candidate.id !== "string" || !/^(?:disk\d+|uuid:[A-Za-z0-9-]+)$/i.test(candidate.id)) continue;
      const history = Array.isArray(candidate.history) ? candidate.history.filter((sample): sample is StorageTelemetrySample => Boolean(sample && typeof sample === "object" && typeof (sample as StorageTelemetrySample).at === "string")).map((sample) => ({
        ...sample,
        temperatureState: ["available", "provider-unavailable", "not-exposed", "unavailable"].includes(sample.temperatureState) ? sample.temperatureState : (sample.temperatureC === null ? "provider-unavailable" : "available"),
      })).slice(-historyLimit) : [];
      const persistedTemperatureState = ["available", "provider-unavailable", "not-exposed", "unavailable"].includes(candidate.temperatureState ?? "")
        ? candidate.temperatureState as StorageTemperatureState
        : candidate.temperatureC === null ? "provider-unavailable" : "available";
      devices[id] = {
        ...candidate,
        temperatureState: persistedTemperatureState,
        sensors: Array.isArray(candidate.sensors) ? candidate.sensors.filter((sensor): sensor is StorageTemperatureSensor => Boolean(sensor && typeof sensor === "object" && typeof (sensor as StorageTemperatureSensor).name === "string" && Number.isFinite((sensor as StorageTemperatureSensor).temperatureC))).map((sensor) => ({ name: sensor.name.slice(0, 120), temperatureC: sensor.temperatureC })) : [],
        sessionMinTemperatureC: candidate.sessionMinTemperatureC ?? null,
        sessionMaxTemperatureC: candidate.sessionMaxTemperatureC ?? null,
        driveReportedMinTemperatureC: candidate.driveReportedMinTemperatureC ?? null,
        driveReportedMaxTemperatureC: candidate.driveReportedMaxTemperatureC ?? null,
        criticalWarning: nullableNumber(candidate.criticalWarning),
        availableSparePct: nullableNumber(candidate.availableSparePct),
        percentageUsed: nullableNumber(candidate.percentageUsed),
        mediaDataIntegrityErrors: nullableNumber(candidate.mediaDataIntegrityErrors),
        unsafeShutdowns: nullableNumber(candidate.unsafeShutdowns),
        powerOnHours: nullableNumber(candidate.powerOnHours),
        history,
        summary: candidate.summary ?? { peakTemperatureC: null, averageTemperatureC: null, peakReadBytesPerSec: null, peakWriteBytesPerSec: null },
      } as StoredDevice;
    }
  }
  const backupEvents = Array.isArray(item.backupEvents) ? item.backupEvents.filter((event): event is StorageBackupEvent => Boolean(event && typeof event === "object" && typeof (event as StorageBackupEvent).at === "string" && ["started", "completed", "failed"].includes((event as StorageBackupEvent).state))).slice(-EVENT_LIMIT) : [];
  return { devices, backupEvents };
}

function cloneStatus(status: StorageTelemetryStatus): StorageTelemetryStatus {
  return {
    ...status,
    devices: status.devices.map((device) => ({ ...device, history: [...device.history], sensors: [...device.sensors], summary: { ...device.summary } })),
    backupEvents: status.backupEvents.map((event) => ({ ...event })),
    backupSummary: { ...status.backupSummary },
  };
}

function parentPath(candidate: string, root: string): boolean {
  const resolved = path.resolve(candidate);
  const base = path.resolve(root);
  return resolved === base || resolved.startsWith(`${base}${path.sep}`);
}

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function createStorageTelemetry(options: StorageTelemetryOptions = {}) {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? (async (command, args) => {
    const result = await execFileAsync(command, args, { encoding: "utf8", timeout: 4_000, maxBuffer: 4 * 1024 * 1024 });
    return result.stdout;
  });
  const resolveConfig = options.resolveConfig ?? readConfig;
  const stateFileOverride = options.stateFile;
  let resolvedStateFile: string | null = stateFileOverride ?? null;
  const now = options.now ?? (() => new Date());
  const historyLimit = options.historyLimit ?? HISTORY_LIMIT;
  const sampleIntervalMs = options.sampleIntervalMs ?? SAMPLE_INTERVAL_MS;
  const inventoryReader = options.volumeInventory ?? (() => listVolumes({ platform, run }));
  const backupReader = options.backupStatus ?? (() => backup.peek());
  const smartctlReader = options.smartctlReader ?? ((device: string) => readSmartctl(device, {
    platform,
    run: async (command, args, runOptions) => ({ stdout: await run(command, args) }),
  }));
  let state: StoredState = { devices: {}, backupEvents: [] };
  let loaded = false;
  let running = false;
  let closing = false;
  let generation = 0;
  let refreshQueue: Promise<unknown> = Promise.resolve();
  let requiredFailure: Error | undefined;
  let timer: NodeJS.Timeout | null = null;
  const inFlightRefreshes = new Set<Promise<StorageTelemetryStatus>>();
  let activeIntervalMs = sampleIntervalMs;
  let persistence: "disk" | "memory" = "disk";
  const previous = new Map<string, Previous>();
  let lastBackupState: string | null = null;
  const smartCache = new Map<string, { at: number; reading: SmartctlReading }>();

  function statePath(config: ZeroOSConfig): string {
    // Follow the verified config each sample: a data-root move must not keep
    // writing telemetry into the previous root.
    if (stateFileOverride) return stateFileOverride;
    const root = config.dataRoot.startsWith("~/") ? path.join(os.homedir(), config.dataRoot.slice(2)) : config.dataRoot === "~" ? os.homedir() : config.dataRoot;
    resolvedStateFile = path.join(root, "storage", "telemetry.json");
    return resolvedStateFile;
  }

  async function hydrate() {
    const target = statePath(await resolveConfig()); // Config faults must not be swallowed as stale telemetry.
    if (loaded) return;
    loaded = true;
    try { state = safeState(JSON.parse(await fs.readFile(target, "utf8")), historyLimit); } catch { /* first run or a stale file stays non-fatal */ }
  }

  function canPersist(inventory: VolumeInventory, config: ZeroOSConfig): boolean {
    const root = config.dataRoot.startsWith("~/") ? path.join(os.homedir(), config.dataRoot.slice(2)) : config.dataRoot === "~" ? os.homedir() : config.dataRoot;
    return !inventory.volumes.some((volume) => isAttachedUserVolume(volume) && volume.mountPoint && parentPath(root, volume.mountPoint));
  }

  async function persist(inventory: VolumeInventory, config: ZeroOSConfig) {
    if (!canPersist(inventory, config)) {
      persistence = "memory";
      return;
    }
    persistence = "disk";
    const target = statePath(config);
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const temporary = `${target}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`;
    // SSE #7: a failed write or rename removes this call's own uniquely named temporary; the failure still latches.
    try {
      await fs.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      await fs.rename(temporary, target);
    } catch (error) { await fs.unlink(temporary).catch(() => undefined); throw error; }
  }

  function summary(history: StorageTelemetrySample[]): StorageTelemetrySummary {
    const temperatures = history.map((sample) => sample.temperatureC).filter((value): value is number => value !== null);
    const reads = history.map((sample) => sample.readBytesPerSec).filter((value): value is number => value !== null);
    const writes = history.map((sample) => sample.writeBytesPerSec).filter((value): value is number => value !== null);
    return {
      peakTemperatureC: temperatures.length ? Math.max(...temperatures) : null,
      averageTemperatureC: temperatures.length ? temperatures.reduce((sum, value) => sum + value, 0) / temperatures.length : null,
      peakReadBytesPerSec: reads.length ? Math.max(...reads) : null,
      peakWriteBytesPerSec: writes.length ? Math.max(...writes) : null,
    };
  }

  function backupMetrics(startedAt: string, endedAt: string) {
    const startMs = Date.parse(startedAt);
    const endMs = Date.parse(endedAt);
    const samples = Object.values(state.devices).flatMap((device) => device.history).filter((sample) => {
      const time = Date.parse(sample.at);
      return Number.isFinite(time) && time >= startMs && time <= endMs;
    });
    const temperatures = samples.map((sample) => sample.temperatureC).filter((value): value is number => value !== null && Number.isFinite(value));
    const reads = samples.map((sample) => sample.readBytesPerSec).filter((value): value is number => value !== null && Number.isFinite(value));
    const writes = samples.map((sample) => sample.writeBytesPerSec).filter((value): value is number => value !== null && Number.isFinite(value));
    return {
      averageTemperatureC: temperatures.length ? temperatures.reduce((sum, value) => sum + value, 0) / temperatures.length : null,
      peakTemperatureC: temperatures.length ? Math.max(...temperatures) : null,
      peakReadBytesPerSec: reads.length ? Math.max(...reads) : null,
      peakWriteBytesPerSec: writes.length ? Math.max(...writes) : null,
      durationSeconds: Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, (endMs - startMs) / 1_000) : null,
    };
  }

  async function sample(): Promise<StorageTelemetryStatus> {
    await hydrate();
    if (platform !== "darwin") return status(false, "Storage telemetry isn't available on this computer.");
    try {
      // A probe error must not release the sample while its sibling still owns
      // commands. Normalize synchronous throws too, before settling both branches.
      const [inventoryResult, ioregResult] = await Promise.allSettled([
        Promise.resolve().then(() => inventoryReader()),
        Promise.resolve().then(() => run("/usr/sbin/ioreg", ["-r", "-l", "-c", "IOBlockStorageDriver", "-w", "0"])),
      ]);
      if (inventoryResult.status === "rejected") throw inventoryResult.reason;
      if (ioregResult.status === "rejected") throw ioregResult.reason;
      const inventory = inventoryResult.value;
      const ioreg = ioregResult.value;
      const counters = parseIoregCounters(ioreg);
      const atDate = now();
      const at = atDate.toISOString();
      for (const volume of inventory.volumes.filter(isAttachedUserVolume)) {
        const deviceId = volume.id.match(/(disk\d+)/i)?.[1]?.toLowerCase();
        if (!deviceId || !volume.mountPoint || !volume.fileSystem) continue;
        const diskOutput = await run("/usr/sbin/diskutil", ["info", volume.id]).catch(() => "");
        const diskHealth = parseDiskHealth(diskOutput);
        const smartDevice = `/dev/${deviceId}`;
        const cachedSmart = smartCache.get(smartDevice);
        let smart: SmartctlReading;
        if (cachedSmart && atDate.getTime() - cachedSmart.at < SMART_SAMPLE_INTERVAL_MS) {
          smart = cachedSmart.reading;
        } else {
          smart = await smartctlReader(smartDevice).catch(() => ({
            status: "unavailable" as const,
            providerPath: null,
            temperatureC: null,
            sensors: [],
            driveReportedMinTemperatureC: null,
            driveReportedMaxTemperatureC: null,
            criticalWarning: null,
            availableSparePct: null,
            percentageUsed: null,
            mediaDataIntegrityErrors: null,
            unsafeShutdowns: null,
            powerOnHours: null,
          }));
          smartCache.set(smartDevice, { at: atDate.getTime(), reading: smart });
        }
        const temperatureC = smart.temperatureC ?? diskHealth.temperatureC;
        const temperatureState: StorageTemperatureState = temperatureC !== null
          ? "available"
          : smart.status === "not-exposed"
            ? "not-exposed"
            : smart.status === "provider-unavailable"
              ? "provider-unavailable"
              : smart.status === "unavailable"
                ? "unavailable"
                : "not-exposed";
        const stableId = (field(diskOutput, "Volume UUID") ?? field(diskOutput, "Disk / Partition UUID"))
          ? `uuid:${field(diskOutput, "Volume UUID") ?? field(diskOutput, "Disk / Partition UUID")}`
          : deviceId;
        const counter = counters.get(deviceId);
        const prior = previous.get(deviceId);
        let readRate: number | null = null;
        let writeRate: number | null = null;
        if (counter && prior && atDate.getTime() - prior.at <= STALE_COUNTER_MS && counter.read >= prior.read && counter.write >= prior.write) {
          const elapsed = (atDate.getTime() - prior.at) / 1_000;
          if (elapsed > 0) {
            readRate = (counter.read - prior.read) / elapsed;
            writeRate = (counter.write - prior.write) / elapsed;
          }
        }
        if (counter) previous.set(deviceId, { ...counter, at: atDate.getTime() });
        const old = state.devices[stableId];
        const sampleValue: StorageTelemetrySample = { at, readBytesPerSec: readRate, writeBytesPerSec: writeRate, temperatureC, temperatureState, health: diskHealth.health };
        const history = [...(old?.history ?? []), sampleValue].slice(-historyLimit);
        const temperatures = history.map((sample) => sample.temperatureC).filter((value): value is number => value !== null && Number.isFinite(value));
        state.devices[stableId] = {
          id: stableId,
          volumeId: volume.id,
          name: volume.name,
          mountPoint: volume.mountPoint,
          fileSystem: volume.fileSystem,
          health: diskHealth.health,
          temperatureC,
          temperatureState,
          sensors: smart.sensors,
          sessionMinTemperatureC: temperatures.length ? Math.min(...temperatures) : null,
          sessionMaxTemperatureC: temperatures.length ? Math.max(...temperatures) : null,
          driveReportedMinTemperatureC: smart.driveReportedMinTemperatureC,
          driveReportedMaxTemperatureC: smart.driveReportedMaxTemperatureC,
          criticalWarning: smart.criticalWarning,
          availableSparePct: smart.availableSparePct,
          percentageUsed: smart.percentageUsed,
          mediaDataIntegrityErrors: smart.mediaDataIntegrityErrors,
          unsafeShutdowns: smart.unsafeShutdowns,
          powerOnHours: smart.powerOnHours,
          readBytesPerSec: readRate,
          writeBytesPerSec: writeRate,
          history,
          summary: summary(history),
        };
      }
      const backupStatus = backupReader();
      if (backupStatus.state !== lastBackupState) {
        if (backupStatus.state === "running") {
          const startTemperatureC = Object.values(state.devices).map((device) => device.temperatureC).find((value): value is number => value !== null) ?? null;
          state.backupEvents = [...state.backupEvents, {
            at: backupStatus.startedAt ?? at,
            state: "started" as const,
            backupName: backupStatus.backupName,
            startTemperatureC,
          }].slice(-EVENT_LIMIT);
        }
        if (backupStatus.state === "succeeded" || backupStatus.state === "failed") {
          const endedAt = backupStatus.finishedAt ?? at;
          const started = [...state.backupEvents].reverse().find((event) => event.state === "started" && (!backupStatus.startedAt || Date.parse(event.at) <= Date.parse(endedAt)));
          const metrics = started ? backupMetrics(started.at, endedAt) : { averageTemperatureC: null, peakTemperatureC: null, peakReadBytesPerSec: null, peakWriteBytesPerSec: null, durationSeconds: null };
          state.backupEvents = [...state.backupEvents, {
            at: endedAt,
            state: backupStatus.state === "succeeded" ? "completed" as const : "failed" as const,
            backupName: backupStatus.backupName,
            startTemperatureC: started?.startTemperatureC ?? null,
            ...metrics,
          }].slice(-EVENT_LIMIT);
        }
        lastBackupState = backupStatus.state;
      }
      if (running) {
        const nextInterval = backupStatus.state === "running" ? 5_000 : sampleIntervalMs;
        if (nextInterval !== activeIntervalMs) {
          if (timer) clearInterval(timer);
          activeIntervalMs = nextInterval;
          installTimer();
        }
      }
      // A concurrent account publication can temporarily fence the layout read.
      // This check has started no write, so do not latch ordinary admission.
      let config: ZeroOSConfig;
      try { config = await resolveConfig(); }
      catch { return status(false, "Storage telemetry is paused until the data root can be verified."); }
      try { await persist(inventory, config); } catch (error) {
        requiredFailure = new Error("Storage telemetry required persistence failed.");
        ordinaryOperations.failFinalization(requiredFailure.message);
        throw error;
      }
      return status(true, null);
    } catch {
      if (requiredFailure) throw requiredFailure;
      return status(false, "Supervisor could not read storage telemetry on this computer. Check that the drives are connected, then try again.");
    }
  }

  function status(available: boolean, message: string | null): StorageTelemetryStatus {
    const completed = [...state.backupEvents].reverse().find((event) => event.state === "completed" || event.state === "failed");
    const durationSeconds = completed?.durationSeconds ?? null;
    return {
      available,
      source: available ? "ioreg+diskutil" : "unavailable",
      persistence,
      stateFile: persistence === "disk" ? resolvedStateFile : null,
      sampleIntervalMs,
      historyLimit,
      devices: Object.values(state.devices),
      backupEvents: state.backupEvents,
      backupSummary: {
        durationSeconds,
        startTemperatureC: completed?.startTemperatureC ?? null,
        averageTemperatureC: completed?.averageTemperatureC ?? null,
        peakTemperatureC: completed?.peakTemperatureC ?? null,
        peakReadBytesPerSec: completed?.peakReadBytesPerSec ?? null,
        peakWriteBytesPerSec: completed?.peakWriteBytesPerSec ?? null,
      },
      message,
    };
  }

  function refresh(periodic = false) {
    const ownership = periodic ? ordinaryOperations.acquireBackground() : ordinaryOperations.acquire();
    if (!ownership) return Promise.resolve(cloneStatus(status(false, "Storage telemetry admission is closed.")));
    const rootLease = acquireDataRootMutation();
    if (!rootLease) { ownership.release(); return Promise.resolve(cloneStatus(status(false, "Data-root relocation is in progress."))); }
    const pending = (async () => {
      try {
        await ownership.prepare();
        const work = refreshQueue.then(() => sample());
        refreshQueue = work.catch(() => undefined);
        return cloneStatus(await work);
      } finally { rootLease(); ownership.release(); }
    })();
    inFlightRefreshes.add(pending);
    void pending.finally(() => inFlightRefreshes.delete(pending)).catch(() => undefined);
    return pending;
  }
  function installTimer() {
    const local = generation, epoch = ordinaryOperations.backgroundGeneration();
    timer = setInterval(() => {
      if (running && local === generation && ordinaryOperations.isBackgroundCurrent(epoch)) void refresh(true).catch(() => undefined);
    }, activeIntervalMs);
    timer.unref();
  }
  async function start() {
    const epoch = ordinaryOperations.backgroundGeneration();
    if (!ordinaryOperations.isBackgroundCurrent(epoch)) return status(false, "Storage telemetry admission is closed.");
    if (closing && inFlightRefreshes.size) return status(false, "Storage telemetry is still stopping.");
    closing = false;
    if (running) return refresh(true);
    running = true;
    const local = ++generation;
    try { await refresh(true); }
    catch (error) {
      // A refused initial config read must not strand a running service without
      // its retry timer. Genuine persistence failure remains sticky and stops.
      if (running && local === generation && ordinaryOperations.isBackgroundCurrent(epoch) && !requiredFailure) { if (timer) clearInterval(timer); installTimer(); }
      else if (local === generation) running = false;
      throw error;
    }
    if (!running || local !== generation || !ordinaryOperations.isBackgroundCurrent(epoch)) return status(false, "Storage telemetry stopped.");
    activeIntervalMs = backupReader().state === "running" ? 5_000 : sampleIntervalMs;
    if (timer) clearInterval(timer);
    installTimer();
    return status(true, null);
  }
  function close() {
    running = false; closing = true; generation++;
    if (timer) clearInterval(timer);
    timer = null;
    activeIntervalMs = sampleIntervalMs;
  }
  async function stop() {
    close();
    await Promise.all([...inFlightRefreshes]);
    if (requiredFailure) throw requiredFailure;
  }

  return { refresh, start, stop, close, status: () => cloneStatus(status(platform === "darwin", platform === "darwin" ? null : "Storage telemetry isn't available on this computer.")), parseIoregCounters };
}

export const storageTelemetry = createStorageTelemetry();
