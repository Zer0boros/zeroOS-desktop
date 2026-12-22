import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ejectVolume, isAttachedUserVolume, listVolumes, parseDiskutilList } from "./volumes.js";

const diskList = `/dev/disk1 (internal, physical):\n   0: GUID_partition_scheme *1.0 TB disk1\n   1: Apple_APFS Container disk2 999 GB disk1s1\n/dev/disk4 (external, physical):\n   0: GUID_partition_scheme *2.0 TB disk4\n   1: EFI EFI 210 MB disk4s1\n   2: Apple_APFS Container disk5 1.9 TB disk4s2\n/dev/disk5 (synthesized):\n   0: APFS Container Scheme - +1.9 TB disk5\n                                 Physical Store disk4s2\n   1: APFS Volume DataA 100 GB disk5s1\n   2: APFS Volume DataB 100 GB disk5s2\n`;
const diskListAfter = `/dev/disk1 (internal, physical):\n   0: GUID_partition_scheme *1.0 TB disk1\n   1: Apple_APFS Container disk2 999 GB disk1s1\n`;
const apfsList = `APFS Containers (1 found)\n+-- Container disk5 11111111-1111-1111-1111-111111111111\n    APFS Container Reference: disk5\n    +-< Physical Store disk4s2\n    |   APFS Physical Store Disk: disk4s2\n    +-> Volume disk5s1\n    |   APFS Volume Disk (Role): disk5s1 (No specific role)\n    +-> Volume disk5s2\n        APFS Volume Disk (Role): disk5s2 (No specific role)\n`;
const df = `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk1s1 1000000 400000 600000 40% /\n/dev/disk5s1 2000000 500000 1500000 25% /Volumes/DataA\n/dev/disk5s2 2000000 500000 1500000 25% /Volumes/DataB\n`;
const info = new Map([
  ["/dev/disk1", "Device Identifier: disk1\nWhole: Yes\nDevice Location: Internal\nDevice / Media Name: Internal\n"],
  ["/dev/disk1s1", "Device Identifier: disk1s1\nVolume Name: Macintosh HD\nMounted: Yes\nMount Point: /\nFile System Personality: APFS\nDevice Location: Internal\nPart of Whole: disk1\nVolume UUID: internal-root\n"],
  ["/dev/disk4", "Device Identifier: disk4\nMedia Name: Portable NVMe\nWhole: Yes\nMounted: No\nMount Point: Not applicable\nDisk Size: 2.0 TB\nDevice Location: External\n"],
  ["/dev/disk4s1", "Device Identifier: disk4s1\nMounted: No\nDevice Location: External\nPart of Whole: disk4\n"],
  ["/dev/disk4s2", "Device Identifier: disk4s2\nMounted: No\nDevice Location: External\nPart of Whole: disk4\nAPFS Container Reference: disk5\n"],
  ["/dev/disk5", "Device Identifier: disk5\nWhole: Yes\nMounted: No\nDevice Location: External\n"],
  ["/dev/disk5s1", "Device Identifier: disk5s1\nVolume Name: DataA\nMounted: Yes\nMount Point: /Volumes/DataA\nFile System Personality: APFS\nDevice Location: External\nPart of Whole: disk5\nAPFS Container Reference: disk5\nVolume UUID: data-a\n"],
  ["/dev/disk5s2", "Device Identifier: disk5s2\nVolume Name: DataB\nMounted: Yes\nMount Point: /Volumes/DataB\nFile System Personality: APFS\nDevice Location: External\nPart of Whole: disk5\nAPFS Container Reference: disk5\nVolume UUID: data-b\n"],
]);

test("volume inventory uses authoritative mounted macOS data and keeps root separate", async () => {
  const commands: string[][] = [];
  const run = async (command: string, args: string[]) => {
    commands.push([command, ...args]);
    if (command.endsWith("diskutil") && args[0] === "list") return diskList;
    if (command.endsWith("df") && args.length === 1) return df;
    if (command.endsWith("df")) return df;
    return info.get(args[1]) ?? "";
  };
  const result = await listVolumes({ platform: "darwin", run });
  assert.equal(result.available, true);
  assert.deepEqual(result.volumes.filter((item) => item.state === "mounted").map((item) => item.mountPoint), ["/", "/Volumes/DataA", "/Volumes/DataB"]);
  assert.equal(result.volumes.find((item) => item.mountPoint === "/Volumes/DataB")?.kind, "external");
  assert.equal(result.volumes.find((item) => item.mountPoint === "/")?.kind, "internal");
  assert.equal(result.volumes.find((item) => item.name === "Portable NVMe")?.state, "connected-unmounted");
  assert.equal(isAttachedUserVolume(result.volumes.find((item) => item.mountPoint === "/")!), false);
  assert.equal(isAttachedUserVolume(result.volumes.find((item) => item.mountPoint === "/Volumes/DataB")!), true);
  assert.equal(isAttachedUserVolume(result.volumes.find((item) => item.name === "Portable NVMe")!), false);
  assert.ok(commands.every((command) => !["mount", "unmount", "eject", "eraseDisk", "partitionDisk"].includes(command[1] ?? "")));
});

test("diskutil list parser distinguishes internal and external devices", () => {
  assert.deepEqual(parseDiskutilList(diskList), [
    { id: "disk1", kind: "internal" },
    { id: "disk4", kind: "external" },
    { id: "disk5", kind: "unknown" },
  ]);
});

test("non-macOS inventory is explicitly unavailable", async () => {
  assert.deepEqual(await listVolumes({ platform: "linux" }), {
    available: false,
    source: "unavailable",
    volumes: [],
    message: "Drive information isn't available on this computer.",
  });
});

function oneDf(device: string, mount = "/") {
  return `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/${device} 1000000 400000 600000 40% ${mount}\n`;
}

type EjectFixtureOptions = {
  ejected?: () => boolean;
  onEject?: () => void;
  deviceForPath?: (value: string) => string;
  changeSelectedIdentity?: () => boolean;
  failAfterEjectInventory?: boolean;
  apfsOutput?: string;
};

function ejectFixture(options: EjectFixtureOptions = {}) {
  const commands: string[][] = [];
  const run = async (command: string, args: string[]) => {
    commands.push([command, ...args]);
    const ejected = options.ejected?.() ?? false;
    if (command.endsWith("diskutil") && args[0] === "list") {
      if (ejected && options.failAfterEjectInventory) throw new Error("inventory unavailable");
      return ejected ? diskListAfter : diskList;
    }
    if (command.endsWith("diskutil") && args[0] === "apfs") return options.apfsOutput ?? apfsList;
    if (command.endsWith("df") && args.length === 1) {
      if (ejected && options.failAfterEjectInventory) throw new Error("inventory unavailable");
      return ejected ? oneDf("disk1s1") : df;
    }
    if (command.endsWith("df")) {
      const value = args.at(-1) ?? "/";
      if (value.startsWith("/dev/disk5s1")) return oneDf("disk5s1", "/Volumes/DataA");
      if (value.startsWith("/dev/disk5s2")) return oneDf("disk5s2", "/Volumes/DataB");
      if (value.startsWith("/dev/disk1s1")) return oneDf("disk1s1");
      return oneDf(options.deviceForPath?.(value) ?? "disk1s1");
    }
    if (command.endsWith("diskutil") && args[0] === "eject") {
      options.onEject?.();
      return "Disk ejected";
    }
    const output = info.get(args[1]) ?? "";
    if (args[1] === "/dev/disk5s2" && options.changeSelectedIdentity?.()) return output.replace("Volume UUID: data-b", "Volume UUID: changed");
    return output;
  };
  return { commands, run };
}

async function protectedFixture(t: test.TestContext, deviceForPath?: (value: string) => string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-volume-safety-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataRoot = path.join(root, "data");
  const runtime = path.join(root, "runtime", "python");
  await fs.mkdir(dataRoot, { recursive: true });
  await fs.mkdir(path.dirname(runtime), { recursive: true });
  await fs.writeFile(runtime, "synthetic");
  return { dataRoot, protectedPaths: [runtime], deviceForPath };
}

test("safe eject uses the authoritative physical disk and refreshes inventory", async (t) => {
  let ejected = false;
  const protectedPaths = await protectedFixture(t);
  const fixture = ejectFixture({ ...protectedPaths, ejected: () => ejected, onEject: () => { ejected = true; } });
  const result = await ejectVolume("/dev/disk5s2", {
    platform: "darwin",
    run: fixture.run,
    dataRoot: protectedPaths.dataRoot,
    protectedPaths: protectedPaths.protectedPaths,
  });
  assert.match(result.message, /ejected safely/);
  assert.equal(result.inventory.volumes.some((item) => item.mountPoint === "/Volumes/DataB"), false);
  assert.deepEqual(fixture.commands.find((command) => command[1] === "eject"), ["/usr/sbin/diskutil", "eject", "/dev/disk4"]);
});

test("an unrelated directly partitioned external disk remains ejectable", async (t) => {
  const protectedPaths = await protectedFixture(t);
  const directList = `/dev/disk1 (internal, physical):\n   0: GUID_partition_scheme *1.0 TB disk1\n   1: Apple_APFS Container disk2 999 GB disk1s1\n/dev/disk6 (external, physical):\n   0: GUID_partition_scheme *1.0 TB disk6\n   1: Microsoft Basic Data MEDIA 999 GB disk6s1\n`;
  const directAfter = `/dev/disk1 (internal, physical):\n   0: GUID_partition_scheme *1.0 TB disk1\n   1: Apple_APFS Container disk2 999 GB disk1s1\n`;
  const directInfo = new Map(info);
  directInfo.set("/dev/disk6", "Device Identifier: disk6\nMedia Name: External Media\nWhole: Yes\nMounted: No\nDevice Location: External\n");
  directInfo.set("/dev/disk6s1", "Device Identifier: disk6s1\nVolume Name: MEDIA\nMounted: Yes\nMount Point: /Volumes/MEDIA\nFile System Personality: ExFAT\nDevice Location: External\nPart of Whole: disk6\nVolume UUID: media\n");
  let ejected = false;
  const commands: string[][] = [];
  const run = async (command: string, args: string[]) => {
    commands.push([command, ...args]);
    if (command.endsWith("diskutil") && args[0] === "list") return ejected ? directAfter : directList;
    if (command.endsWith("diskutil") && args[0] === "apfs") return "No APFS Containers found";
    if (command.endsWith("diskutil") && args[0] === "info") return directInfo.get(args[1]) ?? "";
    if (command.endsWith("diskutil") && args[0] === "eject") { ejected = true; return "Disk ejected"; }
    if (command.endsWith("df") && args.length === 1) return ejected ? oneDf("disk1s1") : `${oneDf("disk1s1").trimEnd()}\n/dev/disk6s1 1000000 400000 600000 40% /Volumes/MEDIA\n`;
    if (command.endsWith("df") && args.at(-1)?.startsWith("/dev/disk6s1")) return oneDf("disk6s1", "/Volumes/MEDIA");
    return oneDf("disk1s1");
  };
  assert.match((await ejectVolume("/dev/disk6s1", { platform: "darwin", run, dataRoot: protectedPaths.dataRoot, protectedPaths: protectedPaths.protectedPaths })).message, /ejected safely/);
  assert.deepEqual(commands.find((command) => command[1] === "eject"), ["/usr/sbin/diskutil", "eject", "/dev/disk6"]);
});

test("safe eject rejects internal, sibling data-root, missing protection, and injected identifiers", async (t) => {
  const protectedPaths = await protectedFixture(t);
  const fixture = ejectFixture(protectedPaths);
  await assert.rejects(ejectVolume("/dev/disk1s1", { platform: "darwin", run: fixture.run, dataRoot: protectedPaths.dataRoot, protectedPaths: protectedPaths.protectedPaths }), /mounted external user volume/);
  await assert.rejects(ejectVolume("/dev/disk4", { platform: "darwin", run: fixture.run, dataRoot: protectedPaths.dataRoot, protectedPaths: protectedPaths.protectedPaths }), /mounted external user volume/);
  await assert.rejects(ejectVolume("/dev/disk99s1", { platform: "darwin", run: fixture.run, dataRoot: protectedPaths.dataRoot, protectedPaths: protectedPaths.protectedPaths }), /mounted external user volume/);
  await assert.rejects(ejectVolume("/dev/disk5s2", { platform: "darwin", run: fixture.run, dataRoot: "/Volumes/DataA/ZeroOS", protectedPaths: protectedPaths.protectedPaths }), /required zeroOS/);
  await assert.rejects(ejectVolume("/dev/disk5s2", { platform: "darwin", run: fixture.run, dataRoot: protectedPaths.dataRoot }), /Protected-path resolution/);
  await assert.rejects(ejectVolume("/dev/disk5s2;rm -rf", { platform: "darwin", run: fixture.run, dataRoot: protectedPaths.dataRoot, protectedPaths: protectedPaths.protectedPaths }), /identifier is invalid/);
  assert.equal(fixture.commands.some((command) => command[1] === "eject"), false);
});

test("busy safe eject fails truthfully and leaves the volume mounted", async (t) => {
  const protectedPaths = await protectedFixture(t);
  const fixture = ejectFixture(protectedPaths);
  const run = async (command: string, args: string[]) => {
    if (command.endsWith("diskutil") && args[0] === "eject") {
      const error = new Error("busy") as Error & { stderr: string };
      error.stderr = "Resource busy";
      throw error;
    }
    return fixture.run(command, args);
  };
  await assert.rejects(ejectVolume("/dev/disk5s2", { platform: "darwin", run, dataRoot: protectedPaths.dataRoot, protectedPaths: protectedPaths.protectedPaths }), /Couldn't eject the drive because it's still in use/);
  let ejected = false;
  const later = ejectFixture({ ...protectedPaths, ejected: () => ejected, onEject: () => { ejected = true; } });
  assert.match((await ejectVolume("/dev/disk5s2", { platform: "darwin", run: later.run, dataRoot: protectedPaths.dataRoot, protectedPaths: protectedPaths.protectedPaths })).message, /ejected safely/);
});

test("concurrent safe eject requests are rejected", async (t) => {
  let release!: () => void;
  let entered!: () => void;
  const atEject = new Promise<void>((resolve) => { entered = resolve; });
  let ejected = false;
  const protectedPaths = await protectedFixture(t);
  const fixture = ejectFixture({ ...protectedPaths, ejected: () => ejected, onEject: () => { ejected = true; } });
  const run = async (command: string, args: string[]) => {
    if (command.endsWith("diskutil") && args[0] === "eject") {
      entered();
      await new Promise<void>((resolve) => { release = resolve; });
    }
    return fixture.run(command, args);
  };
  const options = { platform: "darwin" as const, run, dataRoot: protectedPaths.dataRoot, protectedPaths: protectedPaths.protectedPaths };
  const first = ejectVolume("/dev/disk5s2", options);
  await atEject;
  await assert.rejects(ejectVolume("/dev/disk5s2", options), /already in progress/);
  release();
  await first;
});

test("canonical targets and symlink entry locations are both protected", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-volume-links-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const local = path.join(root, "local");
  const externalTarget = path.join(root, "external-target");
  await fs.mkdir(local, { recursive: true });
  await fs.mkdir(externalTarget, { recursive: true });

  const externalTargetLink = path.join(local, "model-link");
  await fs.symlink(externalTarget, externalTargetLink);
  const targetFixture = ejectFixture({ deviceForPath: (value) => value.startsWith(externalTarget) ? "disk5s1" : "disk1s1" });
  await assert.rejects(ejectVolume("/dev/disk5s2", {
    platform: "darwin",
    run: targetFixture.run,
    dataRoot: local,
    protectedPaths: [path.join(externalTargetLink, "model")],
  }), /required zeroOS/);

  const dataTargetFixture = ejectFixture({ deviceForPath: (value) => value.startsWith(externalTarget) ? "disk5s1" : "disk1s1" });
  await assert.rejects(ejectVolume("/dev/disk5s2", {
    platform: "darwin",
    run: dataTargetFixture.run,
    dataRoot: externalTargetLink,
    protectedPaths: [local],
  }), /required zeroOS/);

  const externalEntryParent = path.join(root, "external-entry");
  await fs.mkdir(externalEntryParent, { recursive: true });
  const entryLink = path.join(externalEntryParent, "runtime-link");
  await fs.symlink(local, entryLink);
  const entryFixture = ejectFixture({ deviceForPath: (value) => value.startsWith(externalEntryParent) ? "disk5s1" : "disk1s1" });
  await assert.rejects(ejectVolume("/dev/disk5s2", {
    platform: "darwin",
    run: entryFixture.run,
    dataRoot: local,
    protectedPaths: [path.join(entryLink, "python")],
  }), /required zeroOS/);
  assert.equal(targetFixture.commands.some((command) => command[1] === "eject"), false);
  assert.equal(dataTargetFixture.commands.some((command) => command[1] === "eject"), false);
  assert.equal(entryFixture.commands.some((command) => command[1] === "eject"), false);
});

test("incomplete APFS topology and a changed selected identity fail closed", async (t) => {
  const protectedPaths = await protectedFixture(t);
  const incomplete = ejectFixture({ ...protectedPaths, apfsOutput: "APFS Containers (1 found)\n+-- Container disk5\n    +-> Volume disk5s2\n        APFS Volume Disk (Role): disk5s2\n" });
  await assert.rejects(ejectVolume("/dev/disk5s2", {
    platform: "darwin", run: incomplete.run, dataRoot: protectedPaths.dataRoot, protectedPaths: protectedPaths.protectedPaths,
  }), /one supported physical disk/);

  let selectedReads = 0;
  const changed = ejectFixture({ ...protectedPaths, changeSelectedIdentity: () => ++selectedReads >= 3 });
  await assert.rejects(ejectVolume("/dev/disk5s2", {
    platform: "darwin", run: changed.run, dataRoot: protectedPaths.dataRoot, protectedPaths: protectedPaths.protectedPaths,
  }), /changed before eject/);
  assert.equal(changed.commands.some((command) => command[1] === "eject"), false);
});

test("unavailable path placement refuses eject and later valid work can proceed", async (t) => {
  const protectedPaths = await protectedFixture(t);
  const unavailable = ejectFixture({ ...protectedPaths, deviceForPath: () => "disk99s1" });
  await assert.rejects(ejectVolume("/dev/disk5s2", {
    platform: "darwin", run: unavailable.run, dataRoot: protectedPaths.dataRoot, protectedPaths: protectedPaths.protectedPaths,
  }), /Could not match the protected path .* to one drive/);

  let ejected = false;
  const later = ejectFixture({ ...protectedPaths, ejected: () => ejected, onEject: () => { ejected = true; } });
  const result = await ejectVolume("/dev/disk5s2", {
    platform: "darwin", run: later.run, dataRoot: protectedPaths.dataRoot, protectedPaths: protectedPaths.protectedPaths,
  });
  assert.match(result.message, /ejected safely/);
});

test("post-command inventory failure is reported as unconfirmed without retry", async (t) => {
  const protectedPaths = await protectedFixture(t);
  let ejected = false;
  const fixture = ejectFixture({
    ...protectedPaths,
    ejected: () => ejected,
    onEject: () => { ejected = true; },
    failAfterEjectInventory: true,
  });
  await assert.rejects(ejectVolume("/dev/disk5s2", {
    platform: "darwin", run: fixture.run, dataRoot: protectedPaths.dataRoot, protectedPaths: protectedPaths.protectedPaths,
  }), /could not be confirmed.*Do not retry automatically/);
  assert.equal(fixture.commands.filter((command) => command[1] === "eject").length, 1);

  const stillAttached = ejectFixture({ ...protectedPaths });
  await assert.rejects(ejectVolume("/dev/disk5s2", {
    platform: "darwin", run: stillAttached.run, dataRoot: protectedPaths.dataRoot, protectedPaths: protectedPaths.protectedPaths,
  }), /the drive is still reported as attached.*Do not retry automatically/);
  assert.equal(stillAttached.commands.filter((command) => command[1] === "eject").length, 1);
});

test("native eject denial and post-approval topology change never issue diskutil eject",async t=>{
 const paths=await protectedFixture(t);
 for(const change of [false,true]){
  let changed=false,calls=0;const fixture=ejectFixture({changeSelectedIdentity:()=>changed});
  await assert.rejects(ejectVolume('/dev/disk5s2',{platform:'darwin',run:fixture.run,...paths,
   confirmEffect:async (effect:import("../shared/contracts/nativeConfirmation.js").ConsequentialEffect)=>{calls++;assert.equal(effect.target,'/dev/disk4');if(!change)throw Error('native denied');changed=true;return {consume:()=>{}};}
  } as any));
  assert.equal(calls,1);assert.equal(fixture.commands.some(c=>c[1]==='eject'),false);
 }
});
