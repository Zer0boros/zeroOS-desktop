import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createStorageTelemetry, parseDiskHealth, parseIoregCounters } from "./storageTelemetry.js";
import { isAttachedUserVolume, listVolumes, type VolumeInventory } from "./volumes.js";

const inventory: VolumeInventory = {
  available: true,
  source: "diskutil",
  message: null,
  volumes: [{
    id: "/dev/disk4s2",
    name: "MEDIA",
    mountPoint: "/Volumes/MEDIA",
    totalBytes: 100,
    usedBytes: 20,
    freeBytes: 80,
    fileSystem: "ExFAT",
    kind: "external",
    state: "mounted",
  }],
};

const ioreg = `+-o IOBlockStorageDriver  <class IOBlockStorageDriver>
    {
      "Statistics" = {"Bytes (Read)"=1000,"Bytes (Write)"=500}
      +-o IOMedia  <class IOMedia>
          "BSD Name" = "disk4"
    }`;

const inventoryDiskList = "/dev/disk4 (external, physical):\n";
const inventoryDf = "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk4s2 100000 20000 80000 20% /Volumes/MEDIA\n";
const inventoryInfo = "Volume Name: MEDIA\nMounted: Yes\nMount Point: /Volumes/MEDIA\nFile System Personality: ExFAT\nDevice Location: External\nPart of Whole: disk4\n";

const inventoryRun = async (_command: string, args: string[]) => {
  if (args[0] === "list") return inventoryDiskList;
  if (args[0] === "-kP") return inventoryDf;
  return inventoryInfo;
};

test("storage telemetry parses cumulative read/write counters by stable disk id", () => {
  assert.deepEqual(parseIoregCounters(ioreg).get("disk4"), { read: 1000, write: 500 });
});

test("storage telemetry preserves unavailable temperature and reports SMART health", () => {
  assert.deepEqual(parseDiskHealth("SMART Status: Verified\nDevice Location: External"), { health: "verified", temperatureC: null });
  assert.deepEqual(parseDiskHealth("Device Location: External"), { health: "unavailable", temperatureC: null });
});

test("storage telemetry calculates rates after a second sample and keeps bounded history", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-storage-telemetry-"));
  let tick = 0;
  let reads = 1000;
  let writes = 500;
  const service = createStorageTelemetry({
    platform: "darwin",
    stateFile: path.join(root, "telemetry.json"),
    historyLimit: 2,
    now: () => new Date(1_000 + tick * 1_000),
    volumeInventory: async () => inventory,
    backupStatus: () => ({ state: "idle", backupName: null, startedAt: null, finishedAt: null } as never),
    run: async (_command, args) => {
      if (args[0] === "info") return "SMART Status: Verified\nVolume UUID: 1111-2222";
      return `+-o IOBlockStorageDriver\n {\n "Statistics" = {"Bytes (Read)"=${reads},"Bytes (Write)"=${writes}}\n +-o IOMedia\n "BSD Name" = "disk4"\n }`;
    },
  });
  await service.refresh();
  tick = 1;
  reads += 400;
  writes += 200;
  const next = await service.refresh();
  const device = next.devices[0];
  assert.equal(device.readBytesPerSec, 400);
  assert.equal(device.writeBytesPerSec, 200);
  assert.equal(device.history.length, 2);
  assert.equal(device.health, "verified");
  assert.equal(device.id, "uuid:1111-2222");
  assert.equal(next.persistence, "disk");
  assert.equal((await fs.stat(path.join(root, "telemetry.json"))).isFile(), true);
  const reloaded = createStorageTelemetry({
    platform: "darwin",
    stateFile: path.join(root, "telemetry.json"),
    historyLimit: 2,
    volumeInventory: async () => inventory,
    backupStatus: () => ({ state: "idle", backupName: null, startedAt: null, finishedAt: null } as never),
    run: async (_command, args) => args[0] === "info" ? "SMART Status: Verified\nVolume UUID: 1111-2222" : ioreg,
  });
  const reloadedStatus = await reloaded.refresh();
  assert.equal(reloadedStatus.devices[0].id, "uuid:1111-2222");
  assert.equal(reloadedStatus.devices[0].history.length, 2);
  await fs.rm(root, { recursive: true, force: true });
});

test("storage telemetry does not persist when the configured data root is the monitored external volume", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-storage-external-"));
  const stateFile = path.join(root, "telemetry.json");
  const service = createStorageTelemetry({
    platform: "darwin",
    stateFile,
    resolveConfig: async () => ({ dataRoot: "/Volumes/MEDIA/ZeroOS", layoutVersion: 1 }),
    volumeInventory: async () => inventory,
    backupStatus: () => ({ state: "idle", backupName: null, startedAt: null, finishedAt: null } as never),
    run: async (_command, args) => args[0] === "info" ? "SMART Status: Verified" : ioreg,
  });
  const status = await service.refresh();
  assert.equal(status.persistence, "memory");
  await assert.rejects(fs.stat(stateFile));
  await fs.rm(root, { recursive: true, force: true });
});

test("mounted external inventory remains available when optional ioreg telemetry fails", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-storage-telemetry-unavailable-"));
  let inventoryReads = 0;
  const service = createStorageTelemetry({
    platform: "darwin",
    stateFile: path.join(root, "telemetry.json"),
    volumeInventory: async () => { inventoryReads += 1; return inventory; },
    run: async () => { throw new Error("ioreg unavailable"); },
  });
  const telemetry = await service.refresh();
  assert.equal(telemetry.available, false);
  assert.equal(inventoryReads, 1);

  const volumes = await listVolumes({ platform: "darwin", run: inventoryRun });
  assert.equal(volumes.available, true);
  assert.equal(volumes.volumes.filter(isAttachedUserVolume).length, 1);
  assert.equal(volumes.volumes.find((volume) => volume.mountPoint === "/Volumes/MEDIA")?.name, "MEDIA");
  await fs.rm(root, { recursive: true, force: true });
});

test("a broken device telemetry read leaves other external devices represented", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-storage-telemetry-device-"));
  const second: VolumeInventory = {
    ...inventory,
    volumes: [...inventory.volumes, {
      id: "/dev/disk5s1",
      name: "ARCHIVE",
      mountPoint: "/Volumes/ARCHIVE",
      totalBytes: 200,
      usedBytes: 40,
      freeBytes: 160,
      fileSystem: "APFS",
      kind: "external",
      state: "mounted",
    }],
  };
  const ioregTwo = `${ioreg}\n+-o IOBlockStorageDriver\n {\n "Statistics" = {"Bytes (Read)"=2000,"Bytes (Write)"=900}\n +-o IOMedia\n "BSD Name" = "disk5"\n }`;
  const service = createStorageTelemetry({
    platform: "darwin",
    stateFile: path.join(root, "telemetry.json"),
    volumeInventory: async () => second,
    run: async (_command, args) => {
      if (args[0] === "info" && args[1] === "/dev/disk5s1") throw new Error("device did not respond");
      if (args[0] === "info") return "SMART Status: Verified\nVolume UUID: 1111-2222";
      return ioregTwo;
    },
  });
  const status = await service.refresh();
  assert.equal(status.available, true);
  assert.equal(status.devices.length, 2);
  assert.equal(status.devices.find((device) => device.volumeId === "/dev/disk5s1")?.health, "unavailable");
  assert.equal(status.devices.find((device) => device.volumeId === "/dev/disk4s2")?.health, "verified");
  await fs.rm(root, { recursive: true, force: true });
});

test("storage telemetry accepts richer temperatures and keeps session range", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-storage-smart-"));
  let tick = 0;
  let smartCalls = 0;
  const service = createStorageTelemetry({
    platform: "darwin",
    stateFile: path.join(root, "telemetry.json"),
    now: () => new Date(10_000 + tick * 31_000),
    volumeInventory: async () => inventory,
    smartctlReader: async () => {
      smartCalls += 1;
      return {
        status: "available",
        providerPath: "/usr/sbin/smartctl",
        temperatureC: smartCalls === 1 ? 40 : 44,
        sensors: [{ name: "Composite", temperatureC: smartCalls === 1 ? 40 : 44 }],
        driveReportedMinTemperatureC: 30,
        driveReportedMaxTemperatureC: 55,
        criticalWarning: 0,
        availableSparePct: 98,
        percentageUsed: 3,
        mediaDataIntegrityErrors: 1,
        unsafeShutdowns: 2,
        powerOnHours: 72,
      };
    },
    run: async (_command, args) => args[0] === "info" ? "SMART Status: Verified" : ioreg,
  });
  const first = await service.refresh();
  tick = 1;
  const second = await service.refresh();
  const device = second.devices[0];
  assert.equal(smartCalls, 2);
  assert.equal(first.devices[0].temperatureC, 40);
  assert.equal(device.temperatureC, 44);
  assert.equal(device.sessionMinTemperatureC, 40);
  assert.equal(device.sessionMaxTemperatureC, 44);
  assert.deepEqual(device.sensors, [{ name: "Composite", temperatureC: 44 }]);
  assert.equal(device.availableSparePct, 98);
  assert.equal(device.percentageUsed, 3);
  assert.equal(device.mediaDataIntegrityErrors, 1);
  assert.equal(device.unsafeShutdowns, 2);
  assert.equal(device.powerOnHours, 72);
  await fs.rm(root, { recursive: true, force: true });
});

test("storage telemetry records observed backup temperature and IO metrics", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-storage-backup-metrics-"));
  let tick = 0;
  let reads = 1000;
  let backupState: "running" | "succeeded" = "running";
  const startedAt = new Date(20_000).toISOString();
  const finishedAt = new Date(50_000).toISOString();
  const service = createStorageTelemetry({
    platform: "darwin",
    stateFile: path.join(root, "telemetry.json"),
    now: () => new Date(20_000 + tick * 30_000),
    volumeInventory: async () => inventory,
    backupStatus: () => ({ state: backupState, backupName: "zeroOS-data-backup-20260910-000001", startedAt, finishedAt: backupState === "succeeded" ? finishedAt : null } as never),
    smartctlReader: async () => ({ status: "available", providerPath: "/usr/sbin/smartctl", temperatureC: tick === 0 ? 40 : 46, sensors: [], driveReportedMinTemperatureC: null, driveReportedMaxTemperatureC: null, criticalWarning: null, availableSparePct: null, percentageUsed: null, mediaDataIntegrityErrors: null, unsafeShutdowns: null, powerOnHours: null }),
    run: async (_command, args) => args[0] === "info" ? "SMART Status: Verified" : `+-o IOBlockStorageDriver\n {\n "Statistics" = {"Bytes (Read)"=${reads},"Bytes (Write)"=500}\n +-o IOMedia\n "BSD Name" = "disk4"\n }`,
  });
  await service.refresh();
  tick = 1;
  reads += 900;
  backupState = "succeeded";
  const status = await service.refresh();
  const event = status.backupEvents.find((candidate) => candidate.state === "completed");
  assert.equal(event?.startTemperatureC, 40);
  assert.equal(event?.peakTemperatureC, 46);
  assert.equal(event?.peakReadBytesPerSec, 30);
  assert.equal(event?.durationSeconds, 30);
  assert.equal(status.backupSummary.peakTemperatureC, 46);
  await fs.rm(root, { recursive: true, force: true });
});
