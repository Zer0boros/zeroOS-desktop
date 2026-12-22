import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createBackupService, type BackupServiceOptions } from "./backup.js";
import type { StagedDataRootCapture } from "./backupCapture.js";
import { OrdinaryOperations } from "./ordinaryOperations.js";

type Coverage = NonNullable<StagedDataRootCapture["managedCoverage"]>;

// Exercise the production receipt and its durable reload without launching scripts
// or capturing/restoring source folders. Every filesystem path is disposable.
async function receipt(t: test.TestContext, managedCoverage: Coverage) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-backup-receipt-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const repo = path.join(root, "repo");
  const data = path.join(root, "data");
  const artifact = path.join(home, "Desktop", "zeroOS-data-backup-20261013-120000");
  const scripts = ["backup", "verify", "restore"].map(name => path.join(repo, `${name}.sh`));
  await Promise.all([artifact, repo, data].map(directory => fs.mkdir(directory, { recursive: true })));
  await Promise.all(scripts.map(script => fs.writeFile(script, "# disposable availability fixture; never executed\n")));
  const operations = new OrdinaryOperations();
  operations.open("running");
  const options: BackupServiceOptions = {
    homeDir: home,
    repoRoot: repo,
    stateFile: path.join(root, "state", "backup.json"),
    backupScript: scripts[0],
    verifyScript: scripts[1],
    restoreScript: scripts[2],
    operationCoordinator: operations,
    acquireRootLease: () => () => undefined,
    audit: { append: async () => undefined },
    resolveConfig: async () => ({ dataRoot: data, layoutVersion: 1 }),
    flushPersistentWrites: async () => undefined,
    now: () => new Date("2026-10-13T12:00:00.000Z"),
    capture: async sourceRoot => ({
      stagingRoot: root, dataRoot: sourceRoot, sourceRoot,
      capturedAt: "2026-10-13T11:59:00.000Z", managedCoverage,
      cleanup: async () => undefined,
    }),
    runner: async (_command, args) => {
      assert.deepEqual(args, args[0] === scripts[0] ? [scripts[0]] : [scripts[1], artifact]);
      return { exitCode: 0, stdout: args[0] === scripts[0] ? `Path: ${artifact}\n` : "Backup valid.\n", stderr: "" };
    },
  };
  const service = createBackupService(options);
  assert.equal((await service.start()).accepted, true);
  await service.waitForCurrentRun();
  const status = await service.status();
  assert.equal(status.state, "succeeded");
  assert.equal(status.verification, "passed");
  assert.equal(status.error, null);
  const message = status.verificationMessage;
  assert.ok(message);
  assert.equal(status.backups[0]?.verificationMessage, message);
  const reloaded = await createBackupService(options).status();
  assert.equal(reloaded.verificationMessage, message);
  assert.equal(reloaded.backups[0]?.verificationMessage, message);
  return message;
}

test("Back Up Here Once captures that directory while the next ordinary backup uses the saved default", async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-backup-folder-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const home=path.join(root,"home"), defaultFolder=path.join(home,"Desktop"), once=path.join(root,"One time");
  const repo=path.join(root,"repo"), data=path.join(root,"data"), captured:string[]=[];
  await Promise.all([defaultFolder,once,repo,data].map(folder=>fs.mkdir(folder,{recursive:true})));
  const scripts=["backup","verify","restore"].map(name=>path.join(repo,name));
  await Promise.all(scripts.map(script=>fs.writeFile(script,"synthetic")));
  const operations=new OrdinaryOperations();operations.open("running");
  let entered!:()=>void,release!:()=>void;
  const copied=new Promise<void>(done=>{entered=done;}),blocked=new Promise<void>(done=>{release=done;});
  const service=createBackupService({homeDir:home,repoRoot:repo,stateFile:path.join(root,"state","backup.json"),
    backupScript:scripts[0],verifyScript:scripts[1],restoreScript:scripts[2],operationCoordinator:operations,
    acquireRootLease:()=>()=>undefined,audit:{append:async()=>undefined},flushPersistentWrites:async()=>undefined,
    resolveConfig:async()=>({dataRoot:data,layoutVersion:1}),
    capture:async()=>({stagingRoot:root,dataRoot:data,sourceRoot:data,capturedAt:"2026-11-14T05:00:00.000Z",cleanup:async()=>undefined}),
    runner:async(_command,args,{env})=>{
      assert.equal(args[0],scripts[0]);
      const folder=env.ZEROOS_BACKUP_SELECTED_FOLDER!;
      captured.push(folder);
      const info=await fs.lstat(folder,{bigint:true});
      assert.equal(env.ZEROOS_BACKUP_SELECTED_DEVICE,String(info.dev));
      assert.equal(env.ZEROOS_BACKUP_SELECTED_INODE,String(info.ino));
      if (captured.length===1){entered();await blocked;}
      return {exitCode:1,stdout:"",stderr:"synthetic stops before output"};
    },
  });
  await service.chooseDefaultFolder(defaultFolder,()=>true);
  try {
    assert.equal((await service.startAtFolder(once,()=>true)).accepted,true);
    await copied;
    await assert.rejects(service.chooseDefaultFolder(once,()=>true),/busy/i);
  }finally{release();}
  await service.waitForCurrentRun();
  assert.equal((await service.backupFolder()).path,defaultFolder);
  assert.equal((await service.start()).accepted,true);
  await service.waitForCurrentRun();
  assert.deepEqual(captured,[once,defaultFolder]);
});

test("external-folder-only receipt reports Completed with exclusions and retains every folder on reload", async t => {
  const external = Array.from({ length: 20 }, (_, index) => `External folder ${index}  ${"x".repeat(30)}`);
  const message = await receipt(t, { locations: 3, failed: 1, excluded: 0, external });
  assert.match(message, /Completed with exclusions — 0 failed drafts not capturable/);
  assert.doesNotMatch(message, / Complete —/);
  for (const folder of external) assert.ok(message.includes(folder));
  assert.ok(message.endsWith(`External folders not captured: ${external.join(", ")}.`));
});

test("receipt remains Complete when no managed or external exclusions exist", async t => {
  const message = await receipt(t, { locations: 3, failed: 1, excluded: 0, external: [] });
  assert.match(message, / Complete — 0 failed drafts not capturable/);
  assert.doesNotMatch(message, /Completed with exclusions|Excluded \(not protected/);
  assert.ok(message.endsWith("External folders not captured: none."));
});

test("mixed exclusions retain managed IDs paths reasons and external folders on reload", async t => {
  const message = await receipt(t, {
    locations: 3, failed: 1, excluded: 1, external: ["External project  alpha"],
    unavailableLocations: [
      { codingProjectId: "missing_project", allocationKey: "a".repeat(64), path: "/disposable/missing  primary", reason: "missing-location" },
      { codingProjectId: "active_project", allocationKey: "b".repeat(64), path: "/disposable/active/project", reason: "missing-active-area" },
    ],
    areaExclusions: [
      { areaId: "revoked_area", path: "/disposable/revoked-area", reason: "missing-revoked-area" },
      { areaId: "active_area", path: "/disposable/active", reason: "missing-active-area" },
      { areaId: "unknown_area", path: "/disposable/unregistered", reason: "unregistered-entry" },
    ],
    taskExclusions: [{ taskId: "excluded_task", reason: "unsupported text" }],
  });
  assert.match(message, /Completed with exclusions — 1 failed drafts not capturable/);
  for (const label of [
    'missing_project "/disposable/missing  primary": missing-location',
    'active_project "/disposable/active/project": missing-active-area',
    'revoked_area "/disposable/revoked-area": missing-revoked-area',
    'active_area "/disposable/active": missing-active-area',
    'unknown_area "/disposable/unregistered": unregistered-entry',
    "excluded_task: unsupported text",
  ]) assert.ok(message.includes(label), label);
  assert.ok(message.includes("Excluded (not protected, restorable or adoptable): "));
  assert.ok(message.endsWith("External folders not captured: External project  alpha."));
});
