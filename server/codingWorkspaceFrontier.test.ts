import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { fork, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { coding, workspace, fs, path, home, config, profile } from './codingWorkspace.fixture.js';
import { workspaceHash } from './codingWorkspaceForms.js';
const exec = promisify(execFile), loader = process.execArgv[process.execArgv.indexOf('--import') + 1];
const execArgv = ['--experimental-test-module-mocks', '--import', loader];
const observer = path.join(home, 'observer');
await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2', new URL('./native/coding-check-helper.c', import.meta.url).pathname, '-o', observer]);
type Process = { pid: number; ppid: number; sec: number; usec: number; status: number };
type Frontier = { mode: string; stage: string; ownerPid: number; root: string; folder: string; home: string; helper: { pid: number; sec: number; usec: number } | null };
const audits: unknown[] = [];
for (const mode of ['crash-directory', 'crash-empty-entry', 'crash-partial-content', 'crash-content', 'crash-native-identity', 'crash-before-prepared-record', 'crash-prepared-record', 'crash-authorized-record', 'crash-published', 'crash-artifact-reserved', 'crash-artifact-temp', 'crash-artifact-published']) test(`T6/R12 actual owner crash ${mode}`, async () => {
 const child = fork(new URL('./codingWorkspaceFrontier.worker.ts', import.meta.url).pathname, [mode], { detached: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], execArgv });
 let stderr = ''; child.stderr!.on('data', b => { stderr += b; });
 const message = await new Promise<Frontier>((resolve, reject) => { const timer = setTimeout(() => reject(new Error('Frontier fixture did not arrive; retain owned process evidence')), 20000); child.once('message', m => { clearTimeout(timer); resolve(m as Frontier); }); child.once('exit', code => { clearTimeout(timer); reject(new Error(`worker ${code}: ${stderr}`)); }); });
 assert.equal(message.ownerPid, child.pid);
 const args = ['observe', String(child.pid), String(child.pid), ...(message.helper ? [String(message.helper.pid)] : [])];
 const observation = JSON.parse((await exec(observer, args)).stdout) as Process[];
 const owner = observation.find(p => p.pid === child.pid); assert.ok(owner); assert.equal(owner.ppid, process.pid);
 if (message.helper) assert.ok(observation.some(p => p.pid === message.helper!.pid && p.ppid === child.pid && p.sec === message.helper!.sec && p.usec === message.helper!.usec));
 const closed = new Promise<void>(r => child.once('close', () => r())); assert.equal(child.kill('SIGKILL'), true); await closed;
 let alive = false;
 if (message.helper) for (let i = 0; i < 50; i++) {
  const current = JSON.parse((await exec(observer, args)).stdout) as Process[];
  alive = current.some(p => p.pid === message.helper!.pid && p.sec === message.helper!.sec && p.usec === message.helper!.usec && p.status !== 5);
  if (!alive) break; await new Promise(r => setTimeout(r, 50));
 }
 assert.equal(alive, false);
 const before = await fs.readFile(path.join(message.root, 'coding/store.json')), store = coding.parseCodingStore(JSON.parse(before.toString())), write = store.writes![0];
 assert.equal(write.helper?.settled ?? false, false); assert.equal(await workspace.reconcileWorkspaceWrite(write), 'unknown');
 const file = async (name: string) => fs.readFile(name).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
 const visible = await file(path.join(message.folder, write.relative)), displaced = await file(write.handoff);
 if (mode === 'crash-published') { assert.equal(visible?.toString(), 'AI'); assert.equal(displaced?.toString(), 'before'); }
 else if (['crash-before-prepared-record', 'crash-prepared-record', 'crash-authorized-record'].includes(mode)) { assert.equal(visible?.toString(), 'before'); assert.equal(displaced?.toString(), 'AI'); }
 else assert.equal(visible, null);
 if (mode === 'crash-empty-entry') assert.equal(displaced?.length, 0);
 if (mode === 'crash-partial-content') assert.equal(displaced?.length, 8192);
 if (['crash-content', 'crash-native-identity'].includes(mode)) assert.equal(displaced?.toString(), 'AI'.repeat(8192));
 const artifactDir = path.join(message.root, 'coding/tasks/workspace-artifacts'), names = await fs.readdir(artifactDir).catch(() => [] as string[]);
 const artifacts = await Promise.all(names.map(async name => ({ name, bytes: (await fs.stat(path.join(artifactDir, name))).size, sha256: workspaceHash(await fs.readFile(path.join(artifactDir, name))) })));
 assert.ok(artifacts.reduce((n, a) => n + a.bytes, 0) <= store.artifacts!.reduce((n, a) => n + a.bytes, 0));
 if (mode.includes('artifact')) { assert.equal(store.artifacts![0].allocation?.state, 'reserved'); await assert.rejects(workspace.validateWorkspaceArtifacts(message.root), /unresolved/); }
 const { recoverAgentSessions, openCodingAgentSessions } = await import('./agentSessions.js');
 assert.equal((await recoverAgentSessions(message.root))[0].runnable, false); const reopened = await openCodingAgentSessions(message.root); await assert.rejects(reopened.startWorkspace((await reopened.snapshot())!.sessions[0].id), /historical session cannot resume/);
 await assert.rejects(workspace.assertWorkspaceQuiescent(message.root), /unconfirmed/);
 await assert.rejects((await import('./backupCapture.js')).captureDataRoot(message.root, { temporaryRoot: home }), /unconfirmed/);
 await config.writeConfig({ dataRoot: message.root }); const pe = JSON.parse(await fs.readFile(path.join(message.root, 'permissions/store.json'), 'utf8'));
 await assert.rejects(workspace.beginWorkspaceTurn({ root: message.root, threadId: store.threads![0].id, expectedRevision: 1, idempotencyId: 'no-replay', requestText: 'no replay', grantId: pe.workspaceGrants[0].id, helper: profile }), /unresolved/);
 assert.deepEqual(await fs.readFile(path.join(message.root, 'coding/store.json')), before);
 const content = (b: Buffer | null) => b === null ? null : { bytes: b.length, sha256: workspaceHash(b) };
 audits.push({ ...message, positiveOwnership: observation, ownerExit: 'SIGKILL observed ChildProcess close', helperAliveAfterEOF: alive, canonicalHelperSettlement: 'Unconfirmed; no fabricated exit receipt', store, reopenedRuntime: await reopened.snapshot(), visible: content(visible), displaced: content(displaced), artifacts, directories: await fs.readdir(message.folder, { recursive: true }), cleanup: 'Retained unresolved synthetic evidence; no replay/disposition.' });
});
for (const mode of ['fail-directory-sync', 'fail-file-sync', 'fail-prepare-parent-sync', 'fail-publish-parent-sync', 'fail-prepared-record', 'fail-authorized-record', 'fail-outcome', 'fail-artifact-temp', 'fail-artifact-parent-sync']) test(`T6/R12 bounded native/owner failure ${mode}`, async () => {
 const result = await exec(process.execPath, [...execArgv, new URL('./codingWorkspaceFrontier.worker.ts', import.meta.url).pathname, mode], { timeout: 25000 }); console.log(result.stdout);
});
after(async () => { const file = path.join(home, 'crash-audit.json'); await fs.writeFile(file, JSON.stringify({ observerSha256: workspaceHash(await fs.readFile(observer)), audits }, null, 2)); console.log(`R12_CRASH_AUDIT ${file} ${workspaceHash(await fs.readFile(file))}`); });
