import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createBackupService, type BackupServiceOptions, type CommandResult } from "./backup.js";
import { SESSION_HEADER_NAME, TRUSTED_UI_ORIGIN, validateLocalRequest, validateSessionCredential } from "./requestGuard.js";

const host = "127.0.0.1:8787";
const session = "backup-session-test";

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-backup-service-"));
  const home = path.join(root, "home");
  const repo = path.join(root, "repo");
  await fs.mkdir(path.join(home, "Desktop"), { recursive: true });
  await fs.mkdir(path.join(root, "data"), { recursive: true });
  await fs.mkdir(path.join(repo, "scripts"), { recursive: true });
  const backupScript = path.join(repo, "scripts", "backup-zeroos-data.sh");
  const verifyScript = path.join(repo, "scripts", "verify-zeroos-data-backup.sh");
  const restoreScript = path.join(repo, "scripts", "restore-zeroos-data.sh");
  await fs.writeFile(backupScript, "#!/bin/bash\n");
  await fs.writeFile(verifyScript, "#!/bin/bash\n");
  await fs.writeFile(restoreScript, "#!/bin/bash\n");
  return { root, home, repo, backupScript, verifyScript, restoreScript };
}

function createService(options: BackupServiceOptions) {
  return createBackupService({
    flushPersistentWrites: async () => undefined,
    capture: async (sourceRoot) => ({
      stagingRoot: path.dirname(sourceRoot),
      dataRoot: sourceRoot,
      sourceRoot,
      capturedAt: "2026-09-13T10:00:00.000Z",
      cleanup: async () => undefined,
    }),
    audit: { append: async () => undefined },
    ...options,
  });
}

const ok = (stdout: string): CommandResult => ({ exitCode: 0, stdout, stderr: "" });

test("authenticated backup start uses only the fixed operation and verifies its receipt", async () => {
  const paths = await fixture();
  const calls: Array<{ command: string; args: string[] }> = [];
  const receipt = path.join(paths.home, "Desktop", "zeroOS-data-backup-20260909-120000");
  try {
    await fs.mkdir(receipt, { recursive: true });
    const service = createService({
      homeDir: paths.home,
      repoRoot: paths.repo,
      stateFile: path.join(paths.root, "state", "backup-status.json"),
      backupScript: paths.backupScript,
      verifyScript: paths.verifyScript,
      restoreScript: paths.restoreScript,
      resolveConfig: async () => ({ dataRoot: path.join(paths.root, "data"), layoutVersion: 1 }),
      runner: async (command, args, options) => {
        assert.equal(options.env.ZEROOS_BACKUP_CONFIG_DIR, path.join(paths.home, ".zeroos"));
        calls.push({ command, args });
        return calls.length === 1 ? ok(`Backup complete.\nPath: ${receipt}\n`) : ok("validated_json=13\nBackup valid.\n");
      },
    });
    const headers = {
      host,
      origin: TRUSTED_UI_ORIGIN,
      "content-type": "application/json",
      [SESSION_HEADER_NAME]: session,
    };
    assert.equal(validateLocalRequest(headers, host).ok, true);
    assert.equal(validateSessionCredential(headers, session).ok, true);

    const started = await service.start();
    assert.equal(started.accepted, true);
    await service.waitForCurrentRun();
    const status = await service.status();
    assert.equal(status.state, "succeeded");
    assert.equal(status.verification, "passed");
    assert.equal(status.backupName, path.basename(receipt));
    assert.equal(status.latestVerifiedBackup, path.basename(receipt));
    assert.equal(status.capturedAt, "2026-09-13T10:00:00.000Z");
    assert.ok(status.verifiedAt);
    assert.deepEqual(calls, [
      { command: "/bin/bash", args: [paths.backupScript] },
      { command: "/bin/bash", args: [paths.verifyScript, receipt] },
    ]);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("status lists unverified Desktop receipts without invoking the full verifier", async () => {
  const paths = await fixture();
  const older = "zeroOS-data-backup-20260909-120020";
  const newer = "zeroOS-data-backup-20260909-120021";
  try {
    await fs.mkdir(path.join(paths.home, "Desktop", older), { recursive: true });
    await fs.mkdir(path.join(paths.home, "Desktop", newer), { recursive: true });
    let verifierCalls = 0;
    const service = createService({
      homeDir: paths.home,
      repoRoot: paths.repo,
      stateFile: path.join(paths.root, "state", "backup-status.json"),
      backupScript: paths.backupScript,
      verifyScript: paths.verifyScript,
      restoreScript: paths.restoreScript,
      runner: async (_command, args) => { if (args[0] === paths.verifyScript) verifierCalls += 1; return ok(`verified ${path.basename(args[1] ?? "")}`); },
    });
    const status = await service.status();
    assert.equal(status.latestVerifiedBackup, null);
    assert.deepEqual(status.backups.map((candidate) => candidate.name), [newer, older]);
    assert.deepEqual(status.backups.map((candidate) => candidate.verificationState), ["unknown", "unknown"]);
    assert.equal(verifierCalls, 0);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("a duplicate backup start is rejected while the known job is running", async () => {
  const paths = await fixture();
  const receipt = path.join(paths.home, "Desktop", "zeroOS-data-backup-20260909-120001");
  let release!: (result: CommandResult) => void;
  const pending = new Promise<CommandResult>((resolve) => { release = resolve; });
  try {
    const service = createService({
      homeDir: paths.home,
      repoRoot: paths.repo,
      stateFile: path.join(paths.root, "state", "backup-status.json"),
      backupScript: paths.backupScript,
      verifyScript: paths.verifyScript,
      restoreScript: paths.restoreScript,
      resolveConfig: async () => ({ dataRoot: path.join(paths.root, "data"), layoutVersion: 1 }),
      runner: async (_command, args) => args[0] === paths.backupScript ? pending : ok("Backup valid.\n"),
    });
    const first = await service.start();
    assert.equal(first.accepted, true);
    const second = await service.start();
    assert.equal(second.accepted, false);
    assert.equal(second.status.state, "running");
    await fs.mkdir(receipt);
    release(ok(`Path: ${receipt}\n`));
    await service.waitForCurrentRun();
    assert.equal((await service.status()).state, "succeeded");
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("backup failure is surfaced without running verification", async () => {
  const paths = await fixture();
  const calls: string[][] = [];
  try {
    const service = createService({
      homeDir: paths.home,
      repoRoot: paths.repo,
      stateFile: path.join(paths.root, "state", "backup-status.json"),
      backupScript: paths.backupScript,
      verifyScript: paths.verifyScript,
      restoreScript: paths.restoreScript,
      resolveConfig: async () => ({ dataRoot: path.join(paths.root, "data"), layoutVersion: 1 }),
      runner: async (_command, args) => {
        calls.push(args);
        return { exitCode: 1, stdout: "", stderr: "permission denied" };
      },
    });
    assert.equal((await service.start()).accepted, true);
    await service.waitForCurrentRun();
    const status = await service.status();
    assert.equal(status.state, "failed");
    assert.equal(status.verification, "not-run");
    assert.match(status.error ?? "", /Backup script failed: permission denied/);
    assert.deepEqual(calls, [[paths.backupScript]]);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("missing or foreign sessions cannot reach backup start", () => {
  const valid = { host, origin: TRUSTED_UI_ORIGIN, "content-type": "application/json", [SESSION_HEADER_NAME]: session };
  for (const headers of [
    { host, origin: TRUSTED_UI_ORIGIN, "content-type": "application/json" },
    { ...valid, [SESSION_HEADER_NAME]: "wrong" },
    { ...valid, origin: "https://evil.example" },
  ]) {
    const local = validateLocalRequest(headers, host);
    const authenticated = local.ok && validateSessionCredential(headers, session).ok;
    assert.equal(authenticated, false);
  }
});

test("restore requires owner confirmation and rejects arbitrary backup paths", async () => {
  const paths = await fixture();
  const calls: string[][] = [];
  try {
    const service = createService({
      homeDir: paths.home,
      repoRoot: paths.repo,
      stateFile: path.join(paths.root, "state", "backup-status.json"),
      backupScript: paths.backupScript,
      verifyScript: paths.verifyScript,
      restoreScript: paths.restoreScript,
      runner: async (_command, args) => { calls.push(args); return ok("Backup valid.\n"); },
    });
    const unconfirmed = await service.startRestore("zeroOS-data-backup-20260909-120010", false);
    assert.equal(unconfirmed.accepted, false);
    assert.equal(unconfirmed.code, "confirmation_required");
    const injected = await service.startRestore("../../etc/passwd", true);
    assert.equal(injected.accepted, false);
    assert.equal(injected.code, "invalid_backup");
    assert.deepEqual(calls, []);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("authenticated restore re-verifies a named Desktop backup and stages it temporarily", async () => {
  const paths = await fixture();
  const backupName = "zeroOS-data-backup-20260909-120011";
  const backupPath = path.join(paths.home, "Desktop", backupName);
  const temporaryPath = path.join(os.tmpdir(), "zeroos-restore.TEST123");
  const calls: Array<{ command: string; args: string[] }> = [];
  try {
    await fs.mkdir(backupPath, { recursive: true });
    const service = createService({
      homeDir: paths.home,
      repoRoot: paths.repo,
      stateFile: path.join(paths.root, "state", "backup-status.json"),
      backupScript: paths.backupScript,
      verifyScript: paths.verifyScript,
      restoreScript: paths.restoreScript,
      runner: async (command, args) => {
        calls.push({ command, args });
        return args[0] === paths.verifyScript
          ? ok("validated_json=13\nBackup valid.\n")
          : ok(`qualification_overall=PASS\nqualification_receipt=${path.join(temporaryPath, "RESTORE-QUALIFICATION.json")}\nRestore complete.\nTemporary restore: ${temporaryPath}\nLive roots changed: no\n`);
      },
    });
    const started = await service.startRestore(backupName, true);
    assert.equal(started.accepted, true);
    await service.waitForCurrentRestore();
    const status = await service.status();
    assert.equal(status.restore.state, "succeeded");
    assert.equal(status.restore.backupName, backupName);
    assert.equal(status.restore.verification, "passed");
    assert.equal(status.restore.temporaryPath, temporaryPath);
    assert.match(status.restore.verificationMessage ?? "", /service qualification is PASS/);
    assert.match(status.restore.verificationMessage ?? "", /service qualification is PASS/);
    assert.deepEqual(calls.slice(0, 2), [
      { command: "/bin/bash", args: [paths.verifyScript, backupPath] },
      { command: "/bin/bash", args: [paths.restoreScript, backupPath] },
    ]);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("a restore script success without a service-qualification receipt is rejected", async () => {
  const paths = await fixture();
  const backupName = "zeroOS-data-backup-20260909-120019";
  const backupPath = path.join(paths.home, "Desktop", backupName);
  const temporaryPath = path.join(os.tmpdir(), "zeroos-restore.OLD123");
  try {
    await fs.mkdir(backupPath, { recursive: true });
    const service = createService({
      homeDir: paths.home,
      repoRoot: paths.repo,
      stateFile: path.join(paths.root, "state", "backup-status.json"),
      backupScript: paths.backupScript,
      verifyScript: paths.verifyScript,
      restoreScript: paths.restoreScript,
      runner: async (_command, args) => args[0] === paths.verifyScript
        ? ok("Backup valid.\n")
        : ok(`Restore complete.\nTemporary restore: ${temporaryPath}\nLive roots changed: no\n`),
    });
    assert.equal((await service.startRestore(backupName, true)).accepted, true);
    await service.waitForCurrentRestore();
    const status = await service.status();
    assert.equal(status.restore.state, "failed");
    assert.match(status.restore.error ?? "", /service-qualification receipt/);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("unverified restore is rejected before the restore script runs", async () => {
  const paths = await fixture();
  const backupName = "zeroOS-data-backup-20260909-120012";
  const backupPath = path.join(paths.home, "Desktop", backupName);
  const calls: string[][] = [];
  try {
    await fs.mkdir(backupPath, { recursive: true });
    const service = createService({
      homeDir: paths.home,
      repoRoot: paths.repo,
      stateFile: path.join(paths.root, "state", "backup-status.json"),
      backupScript: paths.backupScript,
      verifyScript: paths.verifyScript,
      restoreScript: paths.restoreScript,
      runner: async (_command, args) => { calls.push(args); return { exitCode: 1, stdout: "", stderr: "manifest mismatch" }; },
    });
    const started = await service.startRestore(backupName, true);
    assert.equal(started.accepted, true);
    await service.waitForCurrentRestore();
    const status = await service.status();
    assert.equal(status.restore.state, "failed");
    assert.equal(status.restore.verification, "failed");
    assert.match(status.restore.error ?? "", /Backup verification failed: manifest mismatch/);
    assert.deepEqual(calls, [[paths.verifyScript, backupPath]]);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("restore failure is surfaced truthfully and conflicts with backup work", async () => {
  const paths = await fixture();
  const backupName = "zeroOS-data-backup-20260909-120013";
  const backupPath = path.join(paths.home, "Desktop", backupName);
  let release!: (result: CommandResult) => void;
  const pending = new Promise<CommandResult>((resolve) => { release = resolve; });
  let callCount = 0;
  try {
    await fs.mkdir(backupPath, { recursive: true });
    const service = createService({
      homeDir: paths.home,
      repoRoot: paths.repo,
      stateFile: path.join(paths.root, "state", "backup-status.json"),
      backupScript: paths.backupScript,
      verifyScript: paths.verifyScript,
      restoreScript: paths.restoreScript,
      runner: async (_command, args) => {
        callCount += 1;
        if (callCount === 1) return pending;
        if (args[0] === paths.verifyScript) return ok("Backup valid.\n");
        return { exitCode: 1, stdout: "", stderr: "copy failed" };
      },
    });
    assert.equal((await service.startRestore(backupName, true)).accepted, true);
    const conflict = await service.start();
    assert.equal(conflict.accepted, false);
    release(ok("Backup valid.\n"));
    await service.waitForCurrentRestore();
    const status = await service.status();
    assert.equal(status.restore.state, "failed");
    assert.match(status.restore.error ?? "", /Restore script failed: copy failed/);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});


test('managed coverage and every external folder survive durable receipt reload',async()=>{
 const paths=await fixture(),receipt=path.join(paths.home,'Desktop','zeroOS-data-backup-20260909-120009'),names=Array.from({length:20},(_,i)=>'External folder '+i+' '+('x'.repeat(30)));await fs.mkdir(receipt,{recursive:true});
 const options:BackupServiceOptions={homeDir:paths.home,repoRoot:paths.repo,stateFile:path.join(paths.root,'state/backup.json'),backupScript:paths.backupScript,verifyScript:paths.verifyScript,restoreScript:paths.restoreScript,resolveConfig:async()=>({dataRoot:path.join(paths.root,'data'),layoutVersion:1}),runner:async(_cmd,args)=>args[0]===paths.backupScript?ok('Path: '+receipt+'\n'):ok('Backup valid.\n'),capture:async sourceRoot=>({stagingRoot:path.dirname(sourceRoot),dataRoot:sourceRoot,sourceRoot,capturedAt:'2026-09-13T10:00:00.000Z',cleanup:async()=>{},managedCoverage:{locations:3,failed:1,excluded:2,external:names,unavailableLocations:[{codingProjectId:'missing_project',allocationKey:'a'.repeat(64),path:'/disposable/missing  primary',reason:'missing-location'}],areaExclusions:[{areaId:'missing_area',path:'/disposable/revoked-area',reason:'missing-revoked-area'}],taskExclusions:[{taskId:'excluded_task',reason:'unsupported text'}]}})};
 const service=createService(options);await service.start();await service.waitForCurrentRun();const status=await service.status();assert.equal(status.state,'succeeded');assert.match(status.verificationMessage??'',/Completed with exclusions — 2 failed drafts not capturable/);for(const name of [...names,'missing_project','/disposable/missing  primary','missing-location','missing_area','/disposable/revoked-area','missing-revoked-area','excluded_task','unsupported text'])assert.ok(status.verificationMessage?.includes(name));
 const reloaded=await createService(options).status();assert.equal(reloaded.verificationMessage,status.verificationMessage);
});

test('native restore denial prevents restore invocation; artifact changes after approval refuse the frontier',async()=>{
 for(const denied of [true,false]){
  const p=await fixture();const name='zeroOS-data-backup-20260909-120011';await fs.mkdir(path.join(p.home,'Desktop',name));let version='a',prompts=0,restores=0;
  const service=createService({homeDir:p.home,repoRoot:p.repo,stateFile:path.join(p.root,'state.json'),...p,
   resolveConfig:async()=>({dataRoot:path.join(p.root,'data'),layoutVersion:1}),
   inspectArtifact:async()=>({fingerprint:version}) as any,
   runner:async(_command,args)=>{if(args[0]===p.verifyScript){return ok('Backup valid.');}restores++;return ok('');}
  });
  const confirm=async()=>{prompts++;if(denied)throw Error('native denied');version='b';return {consume:()=>{}};};
  try {
   if(denied)await assert.rejects((service.startRestore as any)(name,true,confirm));
   else {await (service.startRestore as any)(name,true,confirm);await service.waitForCurrentRestore();assert.equal((await service.status()).restore.state,'failed');}
   assert.equal(prompts,1);assert.equal(restores,0);
  }finally{await service.waitForCurrentRestore();await fs.rm(p.root,{recursive:true,force:true});}
 }
});


test('native restore verifies before starting its short approval deadline',async()=>{
 const p=await fixture(),name='zeroOS-data-backup-20260909-120012';
 await fs.mkdir(path.join(p.home,'Desktop',name));
 let clock=0,approvedAt=-1,restores=0;const order:string[]=[];
 const service=createService({homeDir:p.home,repoRoot:p.repo,stateFile:path.join(p.root,'state.json'),...p,
  resolveConfig:async()=>({dataRoot:path.join(p.root,'data'),layoutVersion:1}),
  inspectArtifact:async()=>({fingerprint:'stable'}) as any,
  runner:async(_command,args)=>{
   if(args[0]===p.verifyScript){order.push('verify');clock+=180000;return ok('Backup valid.');}
   restores++;order.push('restore');return ok('');
  }});
 try{
  await service.startRestore(name,true,async()=>{order.push('approve');approvedAt=clock;return {consume:()=>{assert.ok(clock-approvedAt<120000,'verification must not exhaust the proof');}};});
  await service.waitForCurrentRestore();
  assert.deepEqual(order,['verify','approve','restore']);assert.equal(restores,1);
 }finally{await service.waitForCurrentRestore();await fs.rm(p.root,{recursive:true,force:true});}
});
