import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createBackupService, type BackupServiceOptions, type CommandResult } from "./backup.js";
import { inspectBackupArtifact } from "./backupArtifactIdentity.js";
import { OrdinaryOperations } from "./ordinaryOperations.js";

const ok = (stdout = "Backup valid.\n"): CommandResult => ({ exitCode: 0, stdout, stderr: "" });

async function fixture() {
  // Keep the HOME and catalog canonical while the native reservation exercises TMPDIR aliases.
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-x05-")));
  const home = path.join(root, "home");
  const repo = path.join(root, "repo");
  await fs.mkdir(path.join(home, "Desktop"), { recursive: true });
  await fs.mkdir(path.join(repo, "scripts"), { recursive: true });
  for (const name of ["backup-zeroos-data.sh", "verify-zeroos-data-backup.sh", "restore-zeroos-data.sh"]) {
    await fs.writeFile(path.join(repo, "scripts", name), "synthetic\n");
  }
  return { root, home, repo, stateFile: path.join(root, "backup-status.json") };
}

async function writeArtifact(home: string, name: string, content = "payload", capturedAt = "2026-09-13T08:00:00.000Z") {
  const backup = path.join(home, "Desktop", name);
  await fs.mkdir(path.join(backup, "ZeroOS"), { recursive: true });
  await fs.writeFile(path.join(backup, "ZeroOS", "payload.txt"), content);
  await fs.writeFile(path.join(backup, "MANIFEST.sha256"), `${"a".repeat(64)}  ZeroOS/payload.txt\n`);
  await fs.writeFile(path.join(backup, "BACKUP-INFO.txt"), `zeroOS data backup\ncreatedAt=${capturedAt}\n`);
  return backup;
}

function serviceOptions(paths: Awaited<ReturnType<typeof fixture>>, overrides: Partial<BackupServiceOptions> = {}): BackupServiceOptions {
  const operations = new OrdinaryOperations();
  operations.open("off");
  return {
    homeDir: paths.home,
    repoRoot: paths.repo,
    stateFile: paths.stateFile,
    operationCoordinator: operations,
    acquireRootLease: () => () => undefined,
    flushPersistentWrites: async () => undefined,
    audit: { append: async () => undefined },
    ...overrides,
  };
}

test("unchanged verified backups remain cheap across repeated status polls", async () => {
  const paths = await fixture();
  let verifierCalls = 0;
  try {
    const names = ["zeroOS-data-backup-20260913-120000", "zeroOS-data-backup-20260913-120001", "zeroOS-data-backup-20260913-120002"];
    for (const name of names) await writeArtifact(paths.home, name, name);
    const service = createBackupService(serviceOptions(paths, {
      runner: async (_command, args) => { if (args[0].endsWith("verify-zeroos-data-backup.sh")) verifierCalls += 1; return ok(); },
    }));
    for (const name of names) assert.equal((await service.verify(name)).accepted, true);
    assert.equal(verifierCalls, names.length);
    for (let poll = 0; poll < 12; poll += 1) {
      const status = await service.status();
      assert.equal(status.backups.filter((candidate) => candidate.verificationState === "verified").length, names.length);
    }
    assert.equal(verifierCalls, names.length);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("same-art unchanged explicit verification requests coalesce", async () => {
  const paths = await fixture();
  const name = "zeroOS-data-backup-20260913-120003";
  let verifierCalls = 0;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  let inspected = 0;
  let bothAdmitted!: () => void;
  const admissionsComplete = new Promise<void>((resolve) => { bothAdmitted = resolve; });
  try {
    await writeArtifact(paths.home, name);
    const service = createBackupService(serviceOptions(paths, {
      inspectArtifact: async (backupPath) => {
        const identity = await inspectBackupArtifact(backupPath);
        inspected += 1;
        if (inspected === 3) bothAdmitted();
        return identity;
      },
      runner: async () => { verifierCalls += 1; entered(); await blocked; return ok(); },
    }));
    const first = service.verify(name);
    await started;
    const second = service.verify(name);
    await admissionsComplete;
    release();
    const [left, right] = await Promise.all([first, second]);
    assert.equal(verifierCalls, 1);
    assert.equal(left.candidate?.verificationState, "verified");
    assert.deepEqual(right.candidate, left.candidate);
  } finally { release?.(); await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("different-artifact verification is serialized and its pending queue is bounded", async () => {
  const paths = await fixture();
  let active = 0;
  let maximumActive = 0;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  let inspected = 0;
  let allAdmitted!: () => void;
  const admissionsComplete = new Promise<void>((resolve) => { allAdmitted = resolve; });
  try {
    const names = Array.from({ length: 9 }, (_, index) => `zeroOS-data-backup-20260913-1201${String(index).padStart(2, "0")}`);
    for (const name of names) await writeArtifact(paths.home, name, name);
    const service = createBackupService(serviceOptions(paths, {
      inspectArtifact: async (backupPath) => {
        const identity = await inspectBackupArtifact(backupPath);
        inspected += 1;
        if (inspected === 10) allAdmitted();
        return identity;
      },
      runner: async () => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        entered();
        await blocked;
        active -= 1;
        return ok();
      },
    }));
    const pending = names.map((name) => service.verify(name));
    await started;
    await admissionsComplete;
    release();
    const results = await Promise.all(pending);
    assert.equal(results.filter((result) => result.accepted).length, 8);
    assert.equal(results.filter((result) => result.code === "busy").length, 1);
    assert.equal(maximumActive, 1);
  } finally { release?.(); await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("payload and control changes invalidate verified state without automatic hashing", async () => {
  const paths = await fixture();
  const name = "zeroOS-data-backup-20260913-120004";
  let verifierCalls = 0;
  try {
    const backup = await writeArtifact(paths.home, name);
    const service = createBackupService(serviceOptions(paths, {
      runner: async () => { verifierCalls += 1; return ok(); },
    }));
    await service.verify(name);
    await fs.writeFile(path.join(backup, "ZeroOS", "payload.txt"), "changed payload");
    let status = await service.status();
    assert.equal(status.backups[0]?.verificationState, "stale");
    assert.equal(status.latestVerifiedBackup, null);
    assert.equal(verifierCalls, 1);

    await service.verify(name);
    const replacement = path.join(paths.root, "replacement-manifest");
    await fs.writeFile(replacement, `${"b".repeat(64)}  ZeroOS/payload.txt\n`);
    await fs.rename(replacement, path.join(backup, "MANIFEST.sha256"));
    status = await service.status();
    assert.equal(status.backups[0]?.verificationState, "stale");
    assert.equal(verifierCalls, 2);

    await service.verify(name);
    const replacementInfo = path.join(paths.root, "replacement-info");
    await fs.writeFile(replacementInfo, "zeroOS data backup\ncreatedAt=2026-09-13T09:00:00.000Z\n");
    await fs.rename(replacementInfo, path.join(backup, "BACKUP-INFO.txt"));
    status = await service.status();
    assert.equal(status.backups[0]?.verificationState, "stale");
    assert.equal(verifierCalls, 3);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("removal and same-name directory replacement cannot inherit verification", async () => {
  const paths = await fixture();
  const name = "zeroOS-data-backup-20260913-120005";
  try {
    const backup = await writeArtifact(paths.home, name);
    const service = createBackupService(serviceOptions(paths, { runner: async () => ok() }));
    await service.verify(name);
    const old = `${backup}-old`;
    await fs.rename(backup, old);
    await writeArtifact(paths.home, name);
    assert.equal((await service.status()).backups.find((item) => item.name === name)?.verificationState, "stale");
    await fs.rm(path.join(paths.home, "Desktop", name), { recursive: true });
    assert.equal((await service.status()).backups.some((item) => item.name === name), false);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("an artifact changed during verification never receives a green receipt", async () => {
  const paths = await fixture();
  const name = "zeroOS-data-backup-20260913-120006";
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  try {
    const backup = await writeArtifact(paths.home, name);
    const service = createBackupService(serviceOptions(paths, {
      runner: async () => { entered(); await blocked; return ok(); },
    }));
    const verification = service.verify(name);
    await started;
    await fs.writeFile(path.join(backup, "ZeroOS", "payload.txt"), "changed during verification");
    release();
    const result = await verification;
    assert.equal(result.candidate?.verificationState, "stale");
    assert.notEqual(result.candidate?.verification, "passed");
  } finally { release?.(); await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("failed and later successful explicit verification publish truthful timestamps", async () => {
  const paths = await fixture();
  const name = "zeroOS-data-backup-20260913-120007";
  const capturedAt = "2026-09-12T07:00:00.000Z";
  let fail = false;
  let currentTime = new Date("2026-09-13T10:00:00.000Z");
  let completedAt = new Date("2026-09-13T10:01:00.000Z");
  try {
    await writeArtifact(paths.home, name, "payload", capturedAt);
    const service = createBackupService(serviceOptions(paths, {
      now: () => currentTime,
      runner: async () => {
        if (fail) return { exitCode: 1, stdout: "", stderr: "digest mismatch" };
        currentTime = completedAt;
        return ok();
      },
    }));
    let result = await service.verify(name);
    assert.equal(result.candidate?.verificationState, "verified");
    fail = true;
    currentTime = new Date("2026-09-13T10:02:00.000Z");
    await new Promise<void>((resolve) => setImmediate(resolve));
    result = await service.verify(name);
    assert.equal(result.candidate?.verificationState, "failed");
    assert.equal(result.candidate?.verifiedAt, null);
    assert.match(result.candidate?.verificationMessage ?? "", /digest mismatch/);
    fail = false;
    currentTime = new Date("2026-09-13T10:03:00.000Z");
    completedAt = new Date("2026-09-13T10:04:00.000Z");
    await new Promise<void>((resolve) => setImmediate(resolve));
    result = await service.verify(name);
    assert.equal(result.candidate?.verificationState, "verified");
    assert.equal(result.candidate?.capturedAt, capturedAt);
    assert.equal(result.candidate?.verifiedAt, "2026-09-13T10:04:00.000Z");
    assert.doesNotMatch(result.candidate?.verificationMessage ?? "", /digest mismatch/);
    assert.notEqual(result.candidate?.capturedAt, result.candidate?.verifiedAt);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("durable receipts survive restart only while cheap artifact identity matches", async () => {
  const paths = await fixture();
  const name = "zeroOS-data-backup-20260913-120008";
  let verifierCalls = 0;
  try {
    const backup = await writeArtifact(paths.home, name);
    const runner = async () => { verifierCalls += 1; return ok(); };
    const first = createBackupService(serviceOptions(paths, { runner }));
    await first.verify(name);
    assert.equal(verifierCalls, 1);
    const second = createBackupService(serviceOptions(paths, { runner }));
    assert.equal((await second.status()).backups[0]?.verificationState, "verified");
    assert.equal(verifierCalls, 1);
    await fs.writeFile(path.join(backup, "ZeroOS", "payload.txt"), "restart change");
    assert.equal((await second.status()).backups[0]?.verificationState, "stale");
    assert.equal(verifierCalls, 1);
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

test("cached verification never bypasses immediate restore verification", async () => {
  const paths = await fixture();
  const name = "zeroOS-data-backup-20260913-120009";
  const temporaryPath = path.join(os.tmpdir(), "zeroos-restore.X05ABC");
  let verifierCalls = 0;
  try {
    await writeArtifact(paths.home, name);
    const service = createBackupService(serviceOptions(paths, {
      runner: async (_command, args) => {
        if (args[0].endsWith("verify-zeroos-data-backup.sh")) { verifierCalls += 1; return ok(); }
        if (args[0].endsWith("restore-zeroos-data.sh")) return ok(`qualification_overall=PASS\nqualification_receipt=${path.join(temporaryPath, "RESTORE-QUALIFICATION.json")}\nTemporary restore: ${temporaryPath}\n`);
        return ok();
      },
    }));
    await service.verify(name);
    await service.status();
    assert.equal(verifierCalls, 1);
    assert.equal((await service.startRestore(name, true)).accepted, true);
    await service.waitForCurrentRestore();
    assert.equal(verifierCalls, 2);
    assert.equal(service.peek().restore.state, "succeeded");
  } finally { await fs.rm(paths.root, { recursive: true, force: true }); }
});

for (const variant of ['exact', 'different-child', 'outside', 'different-receipt'] as const) {
  test(`native Restore canonical reservation: ${variant}`, {skip: process.platform !== 'darwin'}, async () => {
    const previousTmp = process.env.TMPDIR;
    const isolated = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'zeroos-native-restore-alias-'));
    // Exercise this Mac's real /tmp or /var -> /private alias within the isolated TMPDIR.
    process.env.TMPDIR = isolated.replace(/^\/private(?=\/(?:tmp|var)\/)/, '');
    const paths = await fixture();
    let approved: string | undefined;
    let confirmations = 0, consumes = 0, verifications = 0;
    try {
      assert.notEqual(path.resolve(os.tmpdir()), await fs.realpath(os.tmpdir()));
      const name = 'zeroOS-data-backup-20261102-104104';
      await writeArtifact(paths.home, name);
      const dataRoot = path.join(paths.root, 'data');
      await fs.mkdir(dataRoot);
      const operations = new OrdinaryOperations(); operations.open('running');
      const service = createBackupService(serviceOptions(paths, {
        operationCoordinator: operations,
        resolveConfig: async () => ({dataRoot, layoutVersion: 1}),
        runner: async (_command, args) => {
          if (args[0].endsWith('verify-zeroos-data-backup.sh')) { verifications++; return ok(); }
          assert.ok(args[0].endsWith('restore-zeroos-data.sh'));
          assert.equal(args[2], '--reserved-parent');
          assert.equal(args.length, 5);
          const parent = args[3];
          const s = await fs.stat(parent);
          assert.equal(parent, await fs.realpath(parent));
          assert.equal(args[4], `${s.dev}:${s.ino}`);
          assert.equal(s.mode & 0o777, 0o700);
          assert.deepEqual(await fs.readdir(parent), []);
          assert.equal(verifications, 1); assert.equal(consumes, 1);
          assert.equal(approved, path.join(parent, 'zeroos-restore.data'));
          const resultPath = variant === 'different-child' ? path.join(parent, 'zeroos-restore.other')
            : variant === 'outside' ? path.join('/outside', 'zeroos-restore.data') : approved!;
          await fs.mkdir(approved!);
          const receipt = path.join(variant === 'different-receipt' ? parent : resultPath, 'RESTORE-QUALIFICATION.json');
          return ok(`qualification_overall=PASS\nqualification_receipt=${receipt}\nTemporary restore: ${resultPath}\n`);
        },
      }));
      const result = await service.startRestore(name, true, async effect => {
        confirmations++; approved = effect.target;
        assert.equal(effect.kind, 'backup.restore');
        assert.equal(path.dirname(path.dirname(effect.target)), await fs.realpath(os.tmpdir()));
        return {consume: current => { consumes++; assert.deepEqual(current, effect); }};
      });
      assert.equal(result.accepted, true, result.code ?? result.status.restore.error ?? undefined);
      await service.waitForCurrentRestore();
      assert.equal(confirmations, 1); assert.equal(consumes, 1);
      const restored = service.peek().restore;
      assert.equal(restored.state, variant === 'exact' ? 'succeeded' : 'failed', restored.error ?? undefined);
      if (variant === 'exact') assert.equal(restored.temporaryPath, approved);
      else {
        assert.equal(restored.temporaryPath, null);
        assert.match(restored.error ?? '', variant === 'different-receipt' ? /qualification receipt/ : /different destination/);
      }
    } finally {
      if (previousTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTmp;
      // Only this test's explicit disposable tree; no Owner temporary Restore paths.
      await fs.rm(isolated, {recursive: true, force: true});
    }
  });
}
