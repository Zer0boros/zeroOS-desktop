import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { inspectBackupArtifact } from "./backupArtifactIdentity.js";

const execFileAsync = promisify(execFile);
const CONTROL_LIMIT = 16 * 1024 * 1024;

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-x05-ab-"));
  const backup = path.join(root, "backup");
  await fs.mkdir(path.join(backup, "ZeroOS"), { recursive: true });
  await fs.writeFile(path.join(backup, "BACKUP-INFO.txt"), "zeroOS data backup\ncreatedAt=2026-09-13T10:00:00.000Z\n");
  return { root, backup };
}

function line(relative: string, digest = "a"): string {
  return `${digest.repeat(64)}  ${relative}\n`;
}

async function writeManifest(backup: string, relatives: string[]): Promise<void> {
  await fs.writeFile(path.join(backup, "MANIFEST.sha256"), relatives.map((relative, index) => line(relative, String.fromCharCode(97 + index))).join(""));
}

test("two entries under one symlink prefix never descend through the cached link", async () => {
  const paths = await fixture();
  try {
    const external = path.join(paths.root, "external");
    await fs.mkdir(external);
    await fs.writeFile(path.join(external, "a"), "a");
    await fs.writeFile(path.join(external, "b"), "b");
    await fs.symlink(external, path.join(paths.backup, "ZeroOS", "link"));
    await writeManifest(paths.backup, ["ZeroOS/link/a", "ZeroOS/link/b"]);
    const lookups: string[] = [];
    const first = await inspectBackupArtifact(paths.backup, { beforePathLookup: (relative) => { lookups.push(relative); } });
    await fs.writeFile(path.join(external, "b"), "external replacement with different metadata");
    const second = await inspectBackupArtifact(paths.backup);
    assert.deepEqual(lookups, ["ZeroOS", "ZeroOS/link"]);
    assert.equal(second.fingerprint, first.fingerprint);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("three entries sharing a link prefix all remain terminal", async () => {
  const paths = await fixture();
  try {
    const external = path.join(paths.root, "external");
    await fs.mkdir(external);
    for (const name of ["a", "b", "c"]) await fs.writeFile(path.join(external, name), name);
    await fs.symlink(external, path.join(paths.backup, "ZeroOS", "shared"));
    await writeManifest(paths.backup, ["ZeroOS/shared/a", "ZeroOS/shared/b", "ZeroOS/shared/c"]);
    const lookups: string[] = [];
    await inspectBackupArtifact(paths.backup, { beforePathLookup: (relative) => { lookups.push(relative); } });
    assert.deepEqual(lookups, ["ZeroOS", "ZeroOS/shared"]);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("external synthetic files cannot influence identity below a symlink ancestor", async () => {
  const paths = await fixture();
  try {
    const external = path.join(paths.root, "external");
    await fs.mkdir(path.join(external, "nested"), { recursive: true });
    await fs.writeFile(path.join(external, "nested", "asset"), "first");
    await fs.symlink(external, path.join(paths.backup, "ZeroOS", "external"));
    await writeManifest(paths.backup, ["ZeroOS/external/nested/asset", "ZeroOS/external/other"]);
    const first = await inspectBackupArtifact(paths.backup);
    await fs.writeFile(path.join(external, "nested", "asset"), "second and larger");
    await fs.writeFile(path.join(external, "other"), "new external file");
    const second = await inspectBackupArtifact(paths.backup);
    assert.equal(second.fingerprint, first.fingerprint);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("cached missing, special and filesystem-error prefixes remain terminal", async () => {
  const paths = await fixture();
  try {
    const fifo = path.join(paths.backup, "ZeroOS", "fifo");
    await execFileAsync("/usr/bin/mkfifo", [fifo]);
    const tooLong = "x".repeat(300);
    await writeManifest(paths.backup, [
      "ZeroOS/missing/a", "ZeroOS/missing/b",
      "ZeroOS/fifo/a", "ZeroOS/fifo/b",
      `ZeroOS/${tooLong}/a`, `ZeroOS/${tooLong}/b`,
    ]);
    const lookups: string[] = [];
    await inspectBackupArtifact(paths.backup, { beforePathLookup: (relative) => { lookups.push(relative); } });
    assert(lookups.includes("ZeroOS/missing"));
    assert(lookups.includes("ZeroOS/fifo"));
    assert(lookups.includes(`ZeroOS/${tooLong}`));
    assert.equal(lookups.some((relative) => relative.endsWith("/a") || relative.endsWith("/b")), false);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("ordinary repeated directory prefixes remain usable", async () => {
  const paths = await fixture();
  try {
    const shared = path.join(paths.backup, "ZeroOS", "shared");
    await fs.mkdir(shared);
    await fs.writeFile(path.join(shared, "a"), "a");
    await fs.writeFile(path.join(shared, "b"), "b");
    await writeManifest(paths.backup, ["ZeroOS/shared/a", "ZeroOS/shared/b"]);
    const lookups: string[] = [];
    const first = await inspectBackupArtifact(paths.backup, { beforePathLookup: (relative) => { lookups.push(relative); } });
    const unchanged = await inspectBackupArtifact(paths.backup);
    assert.equal(unchanged.fingerprint, first.fingerprint);
    assert(lookups.includes("ZeroOS/shared/a"));
    assert(lookups.includes("ZeroOS/shared/b"));
    await fs.writeFile(path.join(shared, "b"), "changed and larger");
    assert.notEqual((await inspectBackupArtifact(paths.backup)).fingerprint, first.fingerprint);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("a cached directory replaced by a symlink cannot yield a stable fingerprint", async () => {
  const paths = await fixture();
  try {
    const shared = path.join(paths.backup, "ZeroOS", "shared");
    const moved = path.join(paths.backup, "ZeroOS", "shared-old");
    const external = path.join(paths.root, "external");
    await fs.mkdir(shared);
    await fs.mkdir(external);
    for (const target of [shared, external]) {
      await fs.writeFile(path.join(target, "a"), "a");
      await fs.writeFile(path.join(target, "b"), "b");
    }
    await writeManifest(paths.backup, ["ZeroOS/shared/a", "ZeroOS/shared/b"]);
    let replaced = false;
    await assert.rejects(
      inspectBackupArtifact(paths.backup, {
        beforePathLookup: async (relative) => {
          if (relative !== "ZeroOS/shared/b" || replaced) return;
          replaced = true;
          await fs.rename(shared, moved);
          await fs.symlink(external, shared);
        },
      }),
      /changed during identity inspection/,
    );
    assert.equal(replaced, true);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("unchanged valid backup fingerprints remain stable across polls", async () => {
  const paths = await fixture();
  try {
    await fs.writeFile(path.join(paths.backup, "ZeroOS", "payload"), "payload");
    await writeManifest(paths.backup, ["ZeroOS/payload"]);
    const fingerprints = await Promise.all(Array.from({ length: 5 }, () => inspectBackupArtifact(paths.backup)));
    assert.equal(new Set(fingerprints.map((item) => item.fingerprint)).size, 1);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("stable small control files are read exactly and affect the digest", async () => {
  const paths = await fixture();
  try {
    await fs.writeFile(path.join(paths.backup, "ZeroOS", "payload"), "payload");
    await writeManifest(paths.backup, ["ZeroOS/payload"]);
    const reads: Array<{ name: string; requested: number; actual: number }> = [];
    const first = await inspectBackupArtifact(paths.backup, {
      onControlRead: (name, requested, actual) => { reads.push({ name, requested, actual }); },
    });
    assert.equal(reads.length, 2);
    for (const read of reads) assert.equal(read.requested, read.actual + 1);
    await fs.writeFile(path.join(paths.backup, "BACKUP-INFO.txt"), "zeroOS data backup\ncreatedAt=2026-09-13T11:00:00.000Z\n");
    assert.notEqual((await inspectBackupArtifact(paths.backup)).fingerprint, first.fingerprint);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("an initially oversized control file is not opened or read", async () => {
  const paths = await fixture();
  try {
    await fs.writeFile(path.join(paths.backup, "MANIFEST.sha256"), Buffer.alloc(CONTROL_LIMIT + 1, 0x61));
    const reads: string[] = [];
    await inspectBackupArtifact(paths.backup, { onControlRead: (name) => { reads.push(name); } });
    assert.deepEqual(reads, ["BACKUP-INFO.txt"]);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("a control file that grows after admission is read only to one sentinel byte", async () => {
  const paths = await fixture();
  try {
    await fs.writeFile(path.join(paths.backup, "ZeroOS", "payload"), "payload");
    await writeManifest(paths.backup, ["ZeroOS/payload"]);
    const initialSize = (await fs.stat(path.join(paths.backup, "MANIFEST.sha256"))).size;
    let observed: { requested: number; actual: number } | undefined;
    await assert.rejects(inspectBackupArtifact(paths.backup, {
      afterControlAdmission: async (name) => {
        if (name === "MANIFEST.sha256") await fs.appendFile(path.join(paths.backup, name), Buffer.alloc(CONTROL_LIMIT + 1024, 0x62));
      },
      onControlRead: (name, requested, actual) => {
        if (name === "MANIFEST.sha256") observed = { requested, actual };
      },
    }), /changed while reading/);
    assert.deepEqual(observed, { requested: initialSize + 1, actual: initialSize + 1 });
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("a control file that shrinks after admission is rejected", async () => {
  const paths = await fixture();
  try {
    await fs.writeFile(path.join(paths.backup, "ZeroOS", "payload"), "payload");
    await writeManifest(paths.backup, ["ZeroOS/payload"]);
    await assert.rejects(inspectBackupArtifact(paths.backup, {
      afterControlAdmission: async (name) => {
        if (name === "MANIFEST.sha256") await fs.truncate(path.join(paths.backup, name), 8);
      },
    }), /changed while reading/);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("a control file replaced after admission is rejected", async () => {
  const paths = await fixture();
  try {
    await fs.writeFile(path.join(paths.backup, "ZeroOS", "payload"), "payload");
    await writeManifest(paths.backup, ["ZeroOS/payload"]);
    let replaced = false;
    await assert.rejects(inspectBackupArtifact(paths.backup, {
      afterControlAdmission: async (name) => {
        if (name !== "MANIFEST.sha256" || replaced) return;
        replaced = true;
        const target = path.join(paths.backup, name);
        await fs.rename(target, `${target}.old`);
        await fs.writeFile(target, line("ZeroOS/payload", "b"));
      },
    }), /changed/);
    assert.equal(replaced, true);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("a symlink control file is never followed", async () => {
  const paths = await fixture();
  try {
    const external = path.join(paths.root, "external-manifest");
    await fs.writeFile(external, line("ZeroOS/external"));
    await fs.symlink(external, path.join(paths.backup, "MANIFEST.sha256"));
    const reads: string[] = [];
    const first = await inspectBackupArtifact(paths.backup, { onControlRead: (name) => { reads.push(name); } });
    await fs.writeFile(external, `${line("ZeroOS/external")}outside bytes changed\n`);
    const second = await inspectBackupArtifact(paths.backup);
    assert.deepEqual(reads, ["BACKUP-INFO.txt"]);
    assert.equal(second.fingerprint, first.fingerprint);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});
