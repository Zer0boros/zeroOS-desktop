import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import test from 'node:test';
const fixtureHome = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-restart-recovery-'));
process.env.HOME = fixtureHome;
const { projects } = await import('./projects.js');
const conversations = await import('./conversations.js');
const transition = await import('./projectArchiveTransition.js');
const { ordinaryOperations } = await import('./ordinaryOperations.js');
const { setVolumeSourceForTesting } = await import('./fsIdentity.js');
const { simulateRootDataVolume } = await import('./fsIdentity.fixture.js');
const root = path.join(fixtureHome, 'ZeroOS');
const accesses = ['user', 'advanced', 'admin'] as const;
const chat = (id: string, projectId?: string) => ({ id, title: id, createdAt: 1, updatedAt: 2, ...(projectId ? { projectId } : {}), messages: [{ id: `m_${id}`, role: 'user' as const, content: 'synthetic', createdAt: 1 }] });
async function seed() {
  await projects.create({ id: 'p', name: 'Atlas' });
  for (const access of accesses) await conversations.saveWorkspace(access, [chat('A', 'p'), chat('B')], 'A', 0);
}
const intentFile = () => path.join(root, transition.projectArchiveIntentFile);
/** The same intent as if written in an earlier boot: its recorded dev (and the review token
 * that binds it, using the owner's formula) came from that boot's numbering. */
async function renumberIntent(delta: number) {
  const intent = JSON.parse(await fs.readFile(intentFile(), 'utf8'));
  intent.root.dev += delta;
  intent.token = createHash('sha256').update(JSON.stringify({ projectId: intent.projectId, root: intent.root, identities: intent.files.map((f: { before: string | null; version: string | null }) => ({ hash: f.before, version: f.version })) })).digest('hex');
  await fs.writeFile(intentFile(), JSON.stringify(intent)); return intent;
}
/** Interrupt a new archive after its durable intent and before any store write. */
async function interruptedArchive() {
  await seed(); const review = await transition.reviewProjectArchive(root, 'p');
  await assert.rejects(transition.commitProjectArchive(root, 'p', review.token, [{ access: 'user', id: 'A' }], async step => { if (step.startsWith('write:')) throw new Error('simulated power loss'); }), /power loss/);
  return JSON.parse(await fs.readFile(intentFile(), 'utf8'));
}
const state = async () => (await projects.list()).projects.find(p => p.id === 'p')?.state;
test.beforeEach(async () => { await conversations.flushConversationWrites(); await projects.flush(); ordinaryOperations.open('off'); await fs.rm(root, { recursive: true, force: true }); setVolumeSourceForTesting(undefined); });
test.after(async () => { setVolumeSourceForTesting(undefined); await fs.rm(fixtureHome, { recursive: true, force: true }); });

test('a new archive intent reconciles after simulated device renumbering', async () => {
  simulateRootDataVolume();
  const intent = await interruptedArchive();
  assert.equal(intent.root.volume.kind, 'root-data');
  await renumberIntent(2);
  await transition.recoverProjectArchive(root);
  assert.equal(await state(), 'archived');
});

test('a new archive intent on a different Data volume keeps refusing (Recovery behaviour unchanged)', async () => {
  const sim = simulateRootDataVolume();
  await interruptedArchive(); await renumberIntent(2);
  sim.setUuid('DDDDDDDD-2222-4333-8444-555555555555');
  await assert.rejects(transition.recoverProjectArchive(root), /root identity changed/);
  setVolumeSourceForTesting(null);
  await assert.rejects(transition.recoverProjectArchive(root), /root identity changed/, 'no verified volume source');
});

test('a legacy v1 intent stays strictly validated: refused after renumbering, unchanged in the same boot', async () => {
  setVolumeSourceForTesting(null);
  const intent = await interruptedArchive();
  assert.equal(intent.root.volume, undefined);
  simulateRootDataVolume();
  await renumberIntent(2);
  const bytes = await fs.readFile(intentFile(), 'utf8');
  await assert.rejects(transition.recoverProjectArchive(root), /root identity changed/);
  assert.equal(await fs.readFile(intentFile(), 'utf8'), bytes, 'legacy intent is not rewritten or upgraded');
  await renumberIntent(-2);
  await transition.recoverProjectArchive(root);
  assert.equal(await state(), 'archived');
});

test('an intent naming another root path (relocation/restore) still refuses', async () => {
  simulateRootDataVolume();
  await interruptedArchive();
  const intent = JSON.parse(await fs.readFile(intentFile(), 'utf8'));
  intent.root.path = intent.root.path + '-moved'; await fs.writeFile(intentFile(), JSON.stringify(intent));
  await assert.rejects(transition.recoverProjectArchive(root));
});

test('the actual pre-change source (7842d32) refuses a new intent before any write', async () => {
  const { execFile } = await import('node:child_process'), { promisify } = await import('node:util'), exec = promisify(execFile);
  simulateRootDataVolume();
  await interruptedArchive();
  const stores = ['projects/index.json', ...accesses.map(a => `conversations/${a}.json`), transition.projectArchiveIntentFile].map(f => path.join(root, f));
  const before = await Promise.all(stores.map(f => fs.readFile(f)));
  const old = await fs.mkdtemp(path.join(fixtureHome, 'old-source-')), archive = path.join(old, 'source.tar');
  await exec('/usr/bin/git', ['archive', '--format=tar', '-o', archive, '7842d329f6684a8d9eaf7dcc1ac1b82261c66e59'], { cwd: process.cwd() });
  await exec('/usr/bin/tar', ['-xf', archive, '-C', old]); await fs.symlink(await fs.realpath('node_modules'), path.join(old, 'node_modules'));
  const child = path.join(old, 'check.mjs');
  await fs.writeFile(child, `import assert from 'node:assert/strict';const t=await import('./server/projectArchiveTransition.ts');await assert.rejects(t.recoverProjectArchive(process.env.ROOT),/malformed/);console.log('intent refused');`);
  const result = await exec(process.execPath, ['--import', 'tsx', child], { cwd: old, env: { ...process.env, HOME: fixtureHome, ROOT: root } });
  assert.match(result.stdout, /intent refused/);
  assert.deepEqual(await Promise.all(stores.map(f => fs.readFile(f))), before, 'no store or intent byte changed');
});
