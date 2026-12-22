import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { execFile, fork } from 'node:child_process';
import { promisify } from 'node:util';
import { workspaceHash, WORKSPACE_LIMITS } from './codingWorkspaceForms.js';
import { fixture, workspace, permissions, coding, config, profile, fs, path, home } from './codingWorkspace.fixture.js';
const exec = promisify(execFile);
const requestEvidence: unknown[] = [], crashAudit: unknown[] = [];
async function inventory(root: string): Promise<Record<string, string>> {
 const result: Record<string, string> = {};
 async function visit(dir: string) { for (const name of await fs.readdir(dir)) { const file = path.join(dir, name), st = await fs.lstat(file); if (st.isDirectory()) await visit(file); else result[path.relative(root, file)] = workspaceHash(await fs.readFile(file)); } } await visit(root); return result;
}
for (const gitFixture of [false, true]) test(`T1/T2 two owner requests ${gitFixture ? 'dirty Git' : 'non-Git'}; create/idempotency/revision`, async () => {
 const f = await fixture(); await fs.writeFile(path.join(f.folder, 'target.txt'), 'dirty'); await fs.writeFile(path.join(f.folder, 'unrelated'), 'keep');
 if (gitFixture) {
  const git = (...args: string[]) => exec('/usr/bin/git', ['-C', f.folder, '-c', 'user.name=synthetic', '-c', 'user.email=synthetic@invalid', ...args]);
  await git('init', '-b', 'main'); await fs.writeFile(path.join(f.folder, 'target.txt'), 'base'); await git('add', 'target.txt'); await git('commit', '-m', 'synthetic initial'); await fs.writeFile(path.join(f.folder, 'target.txt'), 'dirty');
 }
 await fs.mkdir(path.join(f.folder, 'node_modules')); await fs.writeFile(path.join(f.folder, 'node_modules/package'), 'installed bytes');
 await fs.mkdir(path.join(f.folder, 'dist')); await fs.writeFile(path.join(f.folder, 'dist/output'), 'build bytes');
 await fs.mkdir(path.join(f.folder, 'src'));
 const preexisting = await inventory(f.folder);
 const w = await workspace.registerWorkspace(f.root, f.folder); const grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(f.root, { id: grantId, workspaceId: w.id, root: w.root, operations: ['read', 'create', 'edit'], scopes: [{ kind: 'root', path: '' }] });
 const thread = await workspace.createWorkspaceThread(f.root, w.id);
 for (const [n, before, after] of [[0, 'dirty', 'first'], [1, 'first', 'second']] as const) {
  const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: n, idempotencyId: `request-${n}`, requestText: `edit ${n}`, grantId, helper: profile });
  assert.equal(run.duplicate, false); if (run.duplicate) throw new Error('unexpected duplicate');
  const read = await run.read('target.txt'); assert.equal(read.text, before);
  const write = await run.edit('target.txt', read, after); assert.equal(write.state, 'applied'); await run.complete();
  requestEvidence.push({ fixture: gitFixture ? 'dirty Git' : 'non-Git', request: n + 1, readText: read.text, visibleText: await fs.readFile(path.join(f.folder, 'target.txt'), 'utf8'), before: { dev: read.dev, ino: read.ino, sha: read.sha256 }, prepared: write.prepared, outcome: write.observed, helper: write.helper, handoff: write.handoff, retainedSha: workspaceHash(await fs.readFile(write.handoff)) });
 }
 assert.equal(await fs.readFile(path.join(f.folder, 'target.txt'), 'utf8'), 'second'); assert.equal(await fs.readFile(path.join(f.folder, 'unrelated'), 'utf8'), 'keep');
 assert.equal((await coding.readCodingWorkspaceStore(f.root)).threads[0].turns.length, 2);
 const duplicate = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'request-0', requestText: 'edit 0', grantId, helper: profile }); assert.equal(duplicate.duplicate, true);
 await assert.rejects(workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'stale', requestText: 'stale', grantId, helper: profile }), /revision/);
 const next = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 2, idempotencyId: 'create', requestText: 'create', grantId, helper: profile }); if (next.duplicate) throw new Error('duplicate');
 assert.equal((await next.create('nested/new.txt', 'created')).state, 'applied'); await next.complete();
 const after = await inventory(f.folder); for (const [name, hash] of Object.entries(preexisting)) if (name !== 'target.txt') assert.equal(after[name], hash, `unrelated ${name}`);
 if (gitFixture) { const beforeLegacy = await coding.readCodingWorkspaceStore(f.root), legacy = await fs.mkdtemp(path.join(home, 'legacy-')); await fs.mkdir(path.join(legacy, 'src')); await fs.writeFile(path.join(legacy, 'src/base'), 'legacy fixture');
  const git = (...args: string[]) => exec('/usr/bin/git', ['-C', legacy, '-c', 'user.name=synthetic', '-c', 'user.email=synthetic@invalid', ...args]); await git('init', '-b', 'main'); await git('add', 'src/base'); await git('commit', '-m', 'legacy setup');
  await coding.registerProject({ path: legacy, allowedRoots: ['src'] }); const afterLegacy = await coding.readCodingWorkspaceStore(f.root);
  assert.equal(afterLegacy.schemaVersion, 2); assert.equal(afterLegacy.projects.length, 1); for (const key of ['workspaces', 'threads', 'writes', 'artifacts', 'reservations'] as const) assert.deepEqual(afterLegacy[key], beforeLegacy[key]); }
});
test('T10 v1 requests refuse without migration; v1 legacy writes remain v1', async () => {
 const f = await fixture(false); const file = path.join(f.root, 'coding/store.json'); const before = await fs.readFile(file);
 await assert.rejects(workspace.registerWorkspace(f.root, f.folder), /not_activated/); assert.deepEqual(await fs.readFile(file), before);
 await permissions.grantProject({ projectId: 'legacy', path: f.folder, allowedRoots: ['src'] });
 assert.equal(JSON.parse(await fs.readFile(path.join(f.root, 'permissions/store.json'), 'utf8')).schemaVersion, 1);
});
test('T8/T9 narrowing at prepared boundary and old/new grants remain separate', async () => {
 const f = await fixture(); await fs.writeFile(path.join(f.folder, 'target.txt'), 'before');
 const w = await workspace.registerWorkspace(f.root, f.folder), grantId = `ws_${crypto.randomUUID()}`;
 const initial = { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root' as const, path: '' }], operations: ['read', 'edit'] as Array<'read' | 'edit'> };
 await permissions.grantWorkspaceAtRoot(f.root, initial);
 assert.equal((await permissions.authorizeAtRoot(f.root, 'coding.task.create', w.id)).allowed, false);
 const thread = await workspace.createWorkspaceThread(f.root, w.id);
 const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'narrow', requestText: 'narrow', grantId, helper: profile,
  observe: async m => { if (m.type === 'prepared') await permissions.grantWorkspaceAtRoot(f.root, { ...initial, scopes: [{ kind: 'file', path: 'other.txt' }] }); } });
 if (run.duplicate) throw new Error('duplicate'); const before = await run.read('target.txt'); assert.equal((await run.edit('target.txt', before, 'after')).state, 'not_applied'); await run.stop();
 assert.equal(await fs.readFile(path.join(f.folder, 'target.txt'), 'utf8'), 'before');
 await permissions.grantProject({ projectId: w.id, path: f.folder, allowedRoots: ['src'] }); await permissions.revokeWorkspaceAtRoot(f.root, w.id);
 await assert.rejects(permissions.freezeWorkspaceGrant(f.root, w.id, grantId), /approval/);
 assert.equal((await permissions.authorizeAtRoot(f.root, 'coding.task.create', w.id)).allowed, true);
});
test('T10 mixed versions refuse both grant and workspace entry; v2 legacy grant preserves fields', async () => {
 const f = await fixture(); const w = await workspace.registerWorkspace(f.root, f.folder);
 const codingFile = path.join(f.root, 'coding/store.json'), before = await fs.readFile(codingFile);
 await permissions.grantProject({ projectId: 'legacy', path: f.folder, allowedRoots: ['src'] }); assert.deepEqual(await fs.readFile(codingFile), before);
 const peFile = path.join(f.root, 'permissions/store.json'), pe = JSON.parse(await fs.readFile(peFile, 'utf8')); assert.equal(pe.schemaVersion, 2); assert.deepEqual(pe.workspaceGrants, []); assert.equal(pe.revision, 1);
 assert.throws(() => permissions.parsePermissionStore({ ...pe, schemaVersion: '2' }), /unsupported/);
 await fs.writeFile(codingFile, JSON.stringify({ schemaVersion: 1, projects: [], tasks: [], savedAt: 1 }));
 await assert.rejects(permissions.grantWorkspaceAtRoot(f.root, { id: `ws_${crypto.randomUUID()}`, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['read'] }), /not_activated/);
 await assert.rejects(workspace.registerWorkspace(f.root, f.folder), /not_activated/);
 assert.deepEqual(await fs.readFile(peFile, 'utf8'), JSON.stringify(pe, null, 2) + '\n');
});
test('T12 PE workspace mutation reserves ordinary admission before awaited work', async () => {
 const f = await fixture(), w = await workspace.registerWorkspace(f.root, f.folder), grantId = `ws_${crypto.randomUUID()}`;
 const { ordinaryOperations } = await import('./ordinaryOperations.js');
 const pending = permissions.grantWorkspaceAtRoot(f.root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['read'] });
 try { assert.equal(ordinaryOperations.hasWork(), true); } finally { await pending; } assert.equal(ordinaryOperations.hasWork(), false);
});
test('T11 canonical artifacts validated; restart dispositions are inert', async () => {
 const f = await fixture(); await fs.writeFile(path.join(f.folder, 'target.txt'), 'before'); const w = await workspace.registerWorkspace(f.root, f.folder), grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(f.root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['read', 'edit'] }); const thread = await workspace.createWorkspaceThread(f.root, w.id);
 const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'artifacts', requestText: 'artifacts', grantId, helper: profile }); if (run.duplicate) throw new Error('duplicate');
 await run.read('target.txt'); await run.complete(); await workspace.validateWorkspaceArtifacts(f.root);
 const { recoverAgentSessions, agentOriginAvailability, validateAgentSessions } = await import('./agentSessions.js'); const session = (await validateAgentSessions(f.root))!.sessions[0];
 const before = await fs.readFile(path.join(f.root, 'agent-sessions/store.json')); assert.equal((await recoverAgentSessions(f.root))[0].runnable, false); assert.deepEqual(await fs.readFile(path.join(f.root, 'agent-sessions/store.json')), before);
 await coding.mutateCodingWorkspaceStore(f.root, s => { s.threads = []; s.reservations = []; }); assert.deepEqual(await agentOriginAvailability(f.root, session.origin), { status: 'ORIGIN_UNAVAILABLE', reason: 'UNKNOWN' });
 const a = (await coding.readCodingWorkspaceStore(f.root)).artifacts[0]; await fs.writeFile(path.join(f.root, a.relative), 'tampered'); await assert.rejects(workspace.validateWorkspaceArtifacts(f.root), /integrity/);
});
test('T10 exact b2d864e readers refuse intact forward owner fixtures', async () => {
 const f = await fixture(); await fs.writeFile(path.join(f.folder, 'target.txt'), 'before'); const w = await workspace.registerWorkspace(f.root, f.folder), grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(f.root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['read'] }); const thread = await workspace.createWorkspaceThread(f.root, w.id);
 const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'old-reader', requestText: 'old reader', grantId, helper: profile }); if (run.duplicate) throw new Error('duplicate'); await run.read('target.txt'); await run.complete();
 const base = path.join(home, 'baseline'); await fs.mkdir(base);
 const baselineRepo = process.env.ZEROOS_TEST_BASELINE_REPO;
 if (!baselineRepo || !path.isAbsolute(baselineRepo)) throw new Error('Explicit read-only ZEROOS_TEST_BASELINE_REPO is required for old-reader qualification.');
 const archive = (await exec('/usr/bin/git', ['-C', baselineRepo, 'archive', 'b2d864ee07799c630e80cb2501e8e9ad0cf9233b', 'server', 'shared'], { encoding: 'buffer', maxBuffer: 16777216 })).stdout;
 const tar = path.join(home, 'baseline.tar'); await fs.writeFile(tar, archive); await exec('/usr/bin/tar', ['-xf', tar, '-C', base]);
 await fs.symlink(new URL('../node_modules', import.meta.url).pathname, path.join(base, 'node_modules'));
 const result = await exec(process.execPath, ['--experimental-test-module-mocks', '--import', new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url).pathname, new URL('./codingWorkspaceOldReader.worker.ts', import.meta.url).pathname, base, f.root, home]);
 assert.equal(JSON.parse(result.stdout.trim()).length, 3);
});
test('T6 isolated owner crash after publication retains reservation, no replay or acknowledgement release', async () => {
 const observer = path.join(home, 'process-observer'); await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2', new URL('./native/coding-check-helper.c', import.meta.url).pathname, '-o', observer]);
 const child = fork(new URL('./codingWorkspaceCrash.worker.ts', import.meta.url).pathname, [], { detached: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], execArgv: ['--experimental-test-module-mocks', '--import', new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url).pathname] });
 let stderr = ''; child.stderr!.on('data', b => { stderr += b; });
 type Frontier = { root: string; folder: string; threadId: string; workspaceId: string; grantId: string; helper: { pid: number; sec: number; usec: number } };
 const message = await new Promise<Frontier>((resolve, reject) => { child.once('message', m => resolve(m as Frontier)); child.once('exit', code => reject(new Error(`worker exited ${code}: ${stderr}`))); });
 const observed = JSON.parse((await exec(observer, ['observe', String(child.pid), String(message.helper.pid)])).stdout) as Array<{ pid: number; ppid: number; sec: number; usec: number; status: number }>;
 assert.ok(observed.some(p => p.pid === message.helper.pid && p.ppid === child.pid && p.sec === message.helper.sec && p.usec === message.helper.usec));
 const closed = new Promise<void>(r => child.once('close', () => r())); assert.equal(child.kill('SIGKILL'), true); await closed;
 let alive = false;
 for (let n = 0; n < 50; n++) { const current = JSON.parse((await exec(observer, ['observe', String(child.pid), String(message.helper.pid)])).stdout) as typeof observed; alive = current.some(p => p.pid === message.helper.pid && p.sec === message.helper.sec && p.usec === message.helper.usec && p.status !== 5); if (!alive) break; await new Promise(r => setTimeout(r, 50)); }
 assert.equal(alive, false, 'positively identified helper must close after owned stdin EOF');
 crashAudit.push({ ownerPid: child.pid, ownerExit: 'SIGKILL observed close', helper: message.helper, positiveOwnership: observed, exactHelperAliveAfterEOF: alive, canonicalHelperExit: 'unconfirmed after owner crash; not fabricated' });
 const s = await coding.readCodingWorkspaceStore(message.root), write = s.writes[0]; assert.equal(write.state, 'authorized'); assert.equal(write.helper?.settled, false); assert.equal(await workspace.reconcileWorkspaceWrite(write), 'unknown');
 assert.equal(await fs.readFile(path.join(message.folder, 'target.txt'), 'utf8'), 'AI'); assert.equal(await fs.readFile(write.handoff, 'utf8'), 'before');
 const { recoverAgentSessions } = await import('./agentSessions.js'); const before = await fs.readFile(path.join(message.root, 'coding/store.json'));
 assert.equal((await recoverAgentSessions(message.root))[0].runnable, false); assert.deepEqual(await fs.readFile(path.join(message.root, 'coding/store.json')), before);
 await config.writeConfig({ dataRoot: message.root, layoutVersion: 1 });
 await assert.rejects(workspace.beginWorkspaceTurn({ root: message.root, threadId: message.threadId, expectedRevision: 1, idempotencyId: 'new-thread-ack', requestText: 'acknowledge', grantId: message.grantId, helper: profile }), /unresolved/);
});
for (const loss of ['revoke', 'stop'] as const) test(`T7/T8 ${loss} at prepared boundary cannot publish`, async () => {
 const f = await fixture(); await fs.writeFile(path.join(f.folder, 'target.txt'), 'before');
 const w = await workspace.registerWorkspace(f.root, f.folder), grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(f.root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['read', 'edit'] });
 const thread = await workspace.createWorkspaceThread(f.root, w.id);
 let stopped: Promise<void> | undefined;
 const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: loss, requestText: loss, grantId, helper: profile, observe: async m => {
  if (m.type === 'prepared') { if (loss === 'revoke') await permissions.revokeWorkspaceAtRoot(f.root, w.id); else if (!run.duplicate) stopped = run.stop(); }
 } }); if (run.duplicate) throw new Error('duplicate');
 const prior = await run.read('target.txt'), result = await run.edit('target.txt', prior, 'after');
 assert.equal(result.state, 'not_applied'); assert.equal(result.helper?.settled, true); assert.equal(await fs.readFile(path.join(f.folder, 'target.txt'), 'utf8'), 'before');
 assert.equal(await workspace.reconcileWorkspaceWrite(result), 'not_applied');
 if (stopped) await stopped; else await run.stop();
 const runtime = await (await import('./agentSessions.js')).validateAgentSessions(f.root);
 assert.equal(runtime!.sessions[0].lifecycle, 'cancelled');
});
test('T12 capture and root transition wait for the actual turn lease; external entries are excluded', async () => {
 const f = await fixture(); await fs.writeFile(path.join(f.folder, 'target.txt'), 'before');
 const w = await workspace.registerWorkspace(f.root, f.folder), grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(f.root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['read', 'edit'] }); const thread = await workspace.createWorkspaceThread(f.root, w.id);
 let arrived!: () => void, resume!: () => void; const prepared = new Promise<void>(r => { arrived = r; }), barrier = new Promise<void>(r => { resume = r; });
 const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'capture', requestText: 'capture', grantId, helper: profile, observe: async m => { if (m.type === 'prepared') { arrived(); await barrier; } } }); if (run.duplicate) throw new Error('duplicate');
 const before = await run.read('target.txt'), pending = run.edit('target.txt', before, 'after'); await prepared;
 const { ordinaryOperations } = await import('./ordinaryOperations.js'), { beginDataRootTransition } = await import('./dataRoot.js');
 assert.equal(beginDataRootTransition(), null); const captureOwner = ordinaryOperations.acquire()!; await captureOwner.prepare(); const gate = ordinaryOperations.beginCapture(captureOwner)!;
 try { await assert.rejects(gate.drain(20), /deadline/); resume(); assert.equal((await pending).state, 'applied'); await run.complete(); await gate.drain(1000);
  const { captureDataRoot } = await import('./backupCapture.js'); const staged = await captureDataRoot(f.root, { temporaryRoot: home }); const captured = await inventory(staged.dataRoot), s = await coding.readCodingWorkspaceStore(f.root);
  for (const a of s.artifacts) assert.equal(captured[a.relative], a.sha256);
  assert.ok(!Object.keys(captured).some(p => p.endsWith('target.txt') || path.basename(p).startsWith('.zer0-')));
  assert.equal(await fs.readFile(path.join(f.folder, 'target.txt'), 'utf8'), 'after'); assert.equal(await fs.readFile(s.writes[0].handoff, 'utf8'), 'before');
 } finally { resume(); gate.release(); captureOwner.release(); }
});
test('T15 complete 256 KiB content and conservative retained-count capacity refusal', async () => {
 const f = await fixture(), w = await workspace.registerWorkspace(f.root, f.folder), grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(f.root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['create'] }); const thread = await workspace.createWorkspaceThread(f.root, w.id);
 const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'capacity', requestText: 'capacity', grantId, helper: profile }); if (run.duplicate) throw new Error('duplicate');
 const text = 'a'.repeat(WORKSPACE_LIMITS.fileBytes), written = await run.create('complete.txt', text); assert.equal(written.state, 'applied'); assert.equal(await fs.readFile(path.join(f.folder, 'complete.txt'), 'utf8'), text);
 await assert.rejects(run.create('oversize.txt', text + 'a'), /256 KiB/); await run.complete();
 // Synthetic manifest pressure; not a claim of 256 executed native swaps.
 await coding.mutateCodingWorkspaceStore(f.root, s => { for (let n = 1; n < WORKSPACE_LIMITS.handoffs; n++) { const id = `ww_${crypto.randomUUID()}`; s.writes.push({ ...structuredClone(written), id, callId: `ac_${crypto.randomUUID()}`, handoff: path.join(written.parent, `.zer0-${id.slice(3)}`) }); s.reservations[0].writeIds.push(id); } });
 const next = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 1, idempotencyId: 'full', requestText: 'full', grantId, helper: profile }); if (next.duplicate) throw new Error('duplicate');
 const artifactDirectory = path.join(f.root, 'coding/tasks/workspace-artifacts'), beforeNames = await fs.readdir(artifactDirectory), beforeArtifacts = (await coding.readCodingWorkspaceStore(f.root)).artifacts;
 for (let n = 0; n < 4; n++) await assert.rejects(next.create(`refused-${n}.txt`, `refused unique ${n}`), /capacity/);
 assert.deepEqual(await fs.readdir(artifactDirectory), beforeNames); assert.deepEqual((await coding.readCodingWorkspaceStore(f.root)).artifacts, beforeArtifacts);
 await next.stop(); await assert.rejects(fs.stat(path.join(f.folder, 'refused-0.txt')), { code: 'ENOENT' }); assert.equal(await fs.readFile(path.join(f.folder, 'complete.txt'), 'utf8'), text);
 const st = await fs.stat(path.join(f.folder, 'complete.txt'));
 await coding.mutateCodingWorkspaceStore(f.root, s => { s.writes = s.writes.slice(0, 128).map(w => ({ ...w, op: 'edit', expected: { dev: st.dev, ino: st.ino, mode: st.mode & 0o777, size: WORKSPACE_LIMITS.fileBytes, sha256: written.newSha256 } })); s.reservations[0].writeIds = s.writes.map(w => w.id); });
 const bytesFull = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 2, idempotencyId: 'bytes-full', requestText: 'bytes full', grantId, helper: profile }); if (bytesFull.duplicate) throw new Error('duplicate');
 await assert.rejects(bytesFull.create('byte-refused.txt', 'small'), /capacity/); await bytesFull.stop(); await assert.rejects(fs.stat(path.join(f.folder, 'byte-refused.txt')), { code: 'ENOENT' }); assert.equal(await fs.readFile(path.join(f.folder, 'complete.txt'), 'utf8'), text);
});
test('T11 actual lifecycle, relocation and restore consumers validate v2 artifact references', async () => {
 const f = await fixture(), w = await workspace.registerWorkspace(f.root, f.folder), grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(f.root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['create'] }); const thread = await workspace.createWorkspaceThread(f.root, w.id);
 const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'consumers', requestText: 'consumers', grantId, helper: profile }); if (run.duplicate) throw new Error('duplicate'); const written = await run.create('target.txt', 'canonical'); await run.complete();
 assert.equal(await workspace.reconcileWorkspaceWrite(written), 'applied');
 await fs.rename(path.join(f.folder, 'target.txt'), path.join(f.folder, 'original')); await fs.writeFile(path.join(f.folder, 'target.txt'), 'canonical'); assert.equal(await workspace.reconcileWorkspaceWrite(written), 'unknown'); // same bytes do not prove prepared identity
 for (const d of ['assets', 'biovault', 'continuity', 'conversations', 'deployment', 'knowledge', 'library', 'memory', 'projects']) await fs.mkdir(path.join(f.root, d));
 await fs.writeFile(path.join(f.root, '.zeroos-root'), ''); await fs.writeFile(path.join(f.root, '.zeroos-root.json'), JSON.stringify({ product: 'zeroOS', layoutVersion: 1, createdAt: '2026-10-04T00:00:00Z' }));
 await fs.writeFile(path.join(f.root, 'conversations/admin.json'), JSON.stringify({ schemaVersion: 1, revision: 0, access: 'admin', currentId: '', conversations: [], savedAt: 1 }));
 await fs.writeFile(path.join(f.root, 'memory/memories.json'), JSON.stringify({ schemaVersion: 1, memories: [], savedAt: 1 }));
 const { validateLifecycleIntegrity } = await import('./lifecycleIntegrity.js'), { validateDestination, inventory: tree } = await import('./relocationValidation.js');
 await validateLifecycleIntegrity(f.root); await validateDestination(f.root, await tree(f.root));
 const staged = await (await import('./backupCapture.js')).captureDataRoot(f.root, { temporaryRoot: home });
 const { qualifyRestoredRoot } = await import('./restoreQualification.js');
 const qualify = () => qualifyRestoredRoot({ temporaryPath: staged.stagingRoot, root: staged.dataRoot, backupName: 'zeroOS-data-backup-20261004-000000', recoveryPoint: { backupSchemaVersion: '2', createdAt: '2026-10-04T00:00:00Z', includedRuntime: false, runtimeExcludedByDefault: true, modelsExcluded: true, lifecycleMarkerExcluded: true } });
 assert.equal((await qualify()).services.find(s => s.service === 'Coding')?.status, 'PASS');
 const a = (await coding.readCodingWorkspaceStore(f.root)).artifacts[0]; await fs.writeFile(path.join(f.root, a.relative), 'tamper'); await fs.writeFile(path.join(staged.dataRoot, a.relative), 'tamper');
 await assert.rejects(validateLifecycleIntegrity(f.root), /integrity/); await assert.rejects(validateDestination(f.root, await tree(f.root)), /integrity/);
 assert.equal((await qualify()).services.find(s => s.service === 'Coding')?.status, 'FAIL');
});
test('T7 Stop after publication records the late effect without successful turn completion', async () => {
 const instrumented = path.join(home, 'late-stop-handoff'); await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-Wno-deprecated-declarations', '-O2', '-DCODING_HANDOFF_TEST', new URL('./native/coding-file-handoff.c', import.meta.url).pathname, '-o', instrumented]);
 const f = await fixture(); await fs.writeFile(path.join(f.folder, 'target.txt'), 'before'); const w = await workspace.registerWorkspace(f.root, f.folder), grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(f.root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['read', 'edit'] }); const thread = await workspace.createWorkspaceThread(f.root, w.id); let stopped: Promise<void> | undefined;
 const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'late-stop', requestText: 'late stop', grantId, helper: { path: instrumented, sha256: workspaceHash(await fs.readFile(instrumented)) }, observe: async m => { if (m.type === 'pause' && m.stage === 'after_publish' && !run.duplicate) stopped = run.stop(); } }); if (run.duplicate) throw new Error('duplicate');
 const before = await run.read('target.txt'), result = await run.edit('target.txt', before, 'after'); await stopped;
 assert.equal(result.state, 'applied'); assert.equal(result.helper?.settled, true); assert.equal(await fs.readFile(path.join(f.folder, 'target.txt'), 'utf8'), 'after');
 await assert.rejects(run.complete()); await assert.rejects(run.create('next.txt', 'next'));
 const s = (await (await import('./agentSessions.js')).validateAgentSessions(f.root))!.sessions[0]; assert.equal(s.lifecycle, 'cancelled'); assert.ok(!s.events.some(e => e.kind === 'SESSION_COMPLETED'));
});
test('T3 settled conflict blocks dependent effects and a fresh acknowledged thread', async () => {
 const instrumented = path.join(home, 'conflict-handoff'); await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-Wno-deprecated-declarations', '-O2', '-DCODING_HANDOFF_TEST', new URL('./native/coding-file-handoff.c', import.meta.url).pathname, '-o', instrumented]);
 const f = await fixture(); await fs.writeFile(path.join(f.folder, 'target.txt'), 'before'); const w = await workspace.registerWorkspace(f.root, f.folder), grantId = `ws_${crypto.randomUUID()}`;
 const grant = { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root' as const, path: '' }], operations: ['read', 'edit', 'create'] as Array<'read' | 'edit' | 'create'> }; await permissions.grantWorkspaceAtRoot(f.root, grant); const thread = await workspace.createWorkspaceThread(f.root, w.id);
 const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'conflict', requestText: 'conflict', grantId, helper: { path: instrumented, sha256: workspaceHash(await fs.readFile(instrumented)) }, observe: async m => { if (m.type === 'pause' && m.stage === 'before_publish') await fs.writeFile(path.join(f.folder, 'target.txt'), 'human'); } }); if (run.duplicate) throw new Error('duplicate');
 const before = await run.read('target.txt'), result = await run.edit('target.txt', before, 'AI'); assert.equal(result.state, 'conflict'); assert.equal(result.helper?.settled, true); assert.equal(await workspace.reconcileWorkspaceWrite(result), 'conflict'); assert.equal(await fs.readFile(result.handoff, 'utf8'), 'human');
 await assert.rejects(run.create('dependent.txt', 'next')); await assert.rejects(run.complete()); await run.stop(); assert.equal((await coding.readCodingWorkspaceStore(f.root)).reservations[0].state, 'blocked');
 await permissions.grantWorkspaceAtRoot(f.root, grant); const acknowledged = await workspace.createWorkspaceThread(f.root, w.id);
 await assert.rejects(workspace.beginWorkspaceTurn({ root: f.root, threadId: acknowledged.id, expectedRevision: 0, idempotencyId: 'ack', requestText: 'acknowledged', grantId, helper: profile }), /unresolved/);
});
after(async () => {
 const stores: unknown[] = [];
 for (const name of await fs.readdir(home)) if (name.startsWith('data-')) {
  const file = path.join(home, name, 'coding/store.json'); const bytes = await fs.readFile(file); const s = JSON.parse(bytes.toString()) as { writes?: Array<{ id: string; state: string; helper: unknown; handoff: string }>; artifacts?: unknown[]; reservations?: unknown[] };
  stores.push({ root: path.dirname(path.dirname(file)), storeSha256: workspaceHash(bytes), writes: s.writes?.map(w => ({ id: w.id, state: w.state, helper: w.helper, handoff: w.handoff })), artifacts: s.artifacts, reservations: s.reservations });
 }
 const file = path.join(home, 'audit.json'); await fs.writeFile(file, JSON.stringify({ kind: 'isolated-owner-fixtures', home, productionHelper: profile, requestEvidence, crashAudit, stores, mocks: ['Supervisor READY admission', 'homedir/configuration', 'model provider throws if called', 'RAM normal'], cleanup: 'Retained outside both checkouts; owned helper settlement in receipts. No private payload or live activation.' }, null, 2));
 console.log(`OWNER_AUDIT ${file} ${workspaceHash(await fs.readFile(file))}`);
});
