import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fixture, workspace, coding, permissions, profile, fs, path, home } from './codingWorkspace.fixture.js';
import { workspaceHash, WORKSPACE_LIMITS } from './codingWorkspaceForms.js';
const exec = promisify(execFile);

test('V3 actual read/edit preserves slot custody, durable claim, normal completion and unchanged Runtime V2', async () => {
 const f = await fixture();
 const source = JSON.parse(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8'));
 await fs.writeFile(path.join(f.root, 'coding/store.json'), JSON.stringify({ ...source, schemaVersion: 3, recoverySlots: [], resolutions: [] }));
 const w = await workspace.registerWorkspace(f.root, f.folder), grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(f.root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['read', 'edit', 'create'] });
 const thread = await workspace.createWorkspaceThread(f.root, w.id);
 await fs.writeFile(path.join(f.folder, 'one'), 'before');
 const observer = path.join(home, 'recovery-observer');
 await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2', new URL('./native/coding-check-helper.c', import.meta.url).pathname, '-o', observer]);
 const observation = await import('./codingWorkspaceRecoveryObservation.js').catch(() => null);
 assert.ok(observation, 'Trusted pre-READY observer initialization unavailable');
 const observerProfile = { path: observer, sha256: workspaceHash(await fs.readFile(observer)) };
 const identity = await observation.initializeWorkspaceRecoveryObserver(observerProfile);
 identity.pid = 2;
 assert.equal((await observation.initializeWorkspaceRecoveryObserver(observerProfile)).pid, process.pid, 'Cached producer must not expose mutable proof');
 const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'v3', requestText: 'read and edit', grantId, helper: profile });
 assert.equal(run.duplicate, false); if (run.duplicate) return;
 const before = await run.read('one');
 const write = await run.edit('one', before, 'after');
 assert.equal(write.state, 'applied'); assert.equal(await fs.readFile(path.join(f.folder, 'one'), 'utf8'), 'after');
 const store = await coding.readCodingWorkspaceStore(f.root), slot = store.recoverySlots![0];
 assert.equal(slot.producer.pid, process.pid); assert.ok(slot.producer.sec > 0); assert.ok(slot.producer.pgid > 1); assert.deepEqual(slot.observer, observerProfile); assert.deepEqual(slot.helper, profile);
 assert.deepEqual(slot.claims, [{ writeId: write.id }]); assert.equal(slot.allowance, 65536);
 await run.complete(); await workspace.validateWorkspaceArtifacts(f.root); await workspace.assertWorkspaceQuiescent(f.root);
 assert.equal(JSON.parse(await fs.readFile(path.join(f.root, 'agent-sessions/store.json'), 'utf8')).schemaVersion, 2);
 assert.equal((await workspace.beginWorkspaceTurn({ root: f.root, threadId: thread.id, expectedRevision: 1, idempotencyId: 'v3', requestText: 'read and edit', grantId, helper: profile })).duplicate, true);
 console.log(JSON.stringify({ kind: 'R16_CUSTODY', root: f.root, folder: f.folder, producer: slot.producer, write: write.id, claim: slot.claims, runtimeVersion: 2 }));
});

test('V3 reserved and corrupt required artifacts are validated rather than skipped', async () => {
 const f = await fixture();
 const source = JSON.parse(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8'));
 const hash = workspaceHash('required');
 await fs.writeFile(path.join(f.root, 'coding/store.json'), JSON.stringify({ ...source, schemaVersion: 3, recoverySlots: [], resolutions: [], artifacts: [{ sha256: hash, kind: 'read', bytes: 8, relative: `coding/tasks/workspace-artifacts/${hash}` }] }));
 await assert.rejects(workspace.validateWorkspaceArtifacts(f.root), /integrity/);
 source.schemaVersion = 3; source.recoverySlots = []; source.resolutions = [];
 await fs.writeFile(path.join(f.root, 'coding/store.json'), JSON.stringify(source));
 assert.equal((await coding.readCodingWorkspaceStore(f.root)).schemaVersion, 3);
});

test('V3 near-cap admission reserves allowance and refuses without changing canonical bytes or latching', async () => {
 const f = await fixture(), file = path.join(f.root, 'coding/store.json');
 const source = JSON.parse(await fs.readFile(file, 'utf8'));
 await fs.writeFile(file, JSON.stringify({ ...source, schemaVersion: 3, recoverySlots: [], resolutions: [] }));
 const w = await workspace.registerWorkspace(f.root, f.folder), grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(f.root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['read'] });
 const thread = await workspace.createWorkspaceThread(f.root, w.id);
 // Declared-content codec boundary, not a claim these fixture blobs exist.
 await coding.mutateCodingWorkspaceStore(f.root, s => {
  for (let n = 0; n < 256; n++) { const sha256 = workspaceHash(String(n)); s.artifacts.push({ sha256, kind: 'read', bytes: n < 255 ? WORKSPACE_LIMITS.fileBytes : 0, relative: `coding/tasks/workspace-artifacts/${sha256}` }); }
  const metadata = Buffer.byteLength(JSON.stringify(s, null, 2) + '\n');
  s.artifacts[255].bytes = WORKSPACE_LIMITS.canonicalBytes - 60000 - 2 * metadata - 255 * WORKSPACE_LIMITS.fileBytes;
 }, 'prospective');
 const before = await fs.readFile(file, 'utf8');
 const input = { root: f.root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'near-cap', requestText: 'read', grantId, helper: profile };
 await assert.rejects(workspace.beginWorkspaceTurn(input), /capacity/); assert.equal(await fs.readFile(file, 'utf8'), before);
 await coding.mutateCodingWorkspaceStore(f.root, s => { s.artifacts = []; }, 'prospective');
 const run = await workspace.beginWorkspaceTurn(input); assert.equal(run.duplicate, false); if (!run.duplicate) await run.complete();
});

after(() => console.log(`R16_CUSTODY_HOME ${home}`));
