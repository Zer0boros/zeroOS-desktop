import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import { openAgentSessions, validateAgentSessions, recoverAgentSessions, closeAgentSessionAdmission, flushAgentSessions } from './agentSessions.js';
import { durableWrite } from './lifecycleStoreIO.js';
const exec = promisify(execFile);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const origin = { access: 'admin' as const, conversationId: 'c', messageId: 'u', sha256: hash('synthetic') };
const envelope = { principal: 'local-owner' as const, approval: 'unenabled' as const, capabilities: [{ capability: 'coding.project.tree' as const, version: 1 as const, operation: 'list' as const, projectId: 'p', roots: ['/synthetic/repo'], approvalScope: hash('scope'), grantedAt: 1, policyRef: 'coding.task.create' }] };
async function fixture() {
 const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'runtime-compat-')));
 await fs.mkdir(path.join(root, 'conversations'));
 await fs.writeFile(path.join(root, 'conversations/admin.json'), JSON.stringify({ schemaVersion: 1, access: 'admin', revision: 1, savedAt: 1, currentId: 'c', conversations: [{ id: 'c', title: 'Synthetic', createdAt: 1, updatedAt: 1, messages: [{ id: 'u', role: 'user', content: 'synthetic', createdAt: 1 }] }] }));
 return root;
}
const storeFile = (root: string) => path.join(root, 'agent-sessions/store.json');
// Exact accepted readers, not a hand-written approximation of old semantics.
const readers = ['5b4bff2febd57168df9f3df93c28789994434fc8', 'b60be206c9687708ae518925607f7cdd768b2e47'];
async function oldReader(root: string, commit: string, file: string, accepts: boolean) {
 const baselineRepo = process.env.ZEROOS_TEST_BASELINE_REPO;
 if (!baselineRepo || !path.isAbsolute(baselineRepo)) throw new Error('Explicit read-only ZEROOS_TEST_BASELINE_REPO is required for old-reader qualification.');
 const source = (await exec('/usr/bin/git', ['-C', baselineRepo, 'show', `${commit}:server/agentSessionContracts.ts`])).stdout;
 const parser = path.join(root, `reader-${commit}.ts`); await fs.writeFile(parser, source);
 const code = `import fs from 'node:fs';import {parseAgentSessionStore} from ${JSON.stringify('file://' + parser)};let accepted=false;try{parseAgentSessionStore(JSON.parse(fs.readFileSync(${JSON.stringify(file)},'utf8')));accepted=true;}catch{}process.stdout.write(accepted?'ACCEPT':'REFUSE');`;
 assert.equal((await exec(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code])).stdout, accepts ? 'ACCEPT' : 'REFUSE');
}

test('1F rollback B: exact old readers refuse new records and accept restored matched pre-activation bytes', async () => {
 const root = await fixture(); assert.equal(await validateAgentSessions(root), null); assert.deepEqual(await recoverAgentSessions(root), []);
 const owner = await openAgentSessions(root); const parent = await owner.admit({ origin, envelope, provider: null }); await owner.start(parent.id);
 const oldBytes = await fs.readFile(storeFile(root)); const checkpoint = path.join(root, 'matched-pre-activation'); await fs.mkdir(checkpoint); await fs.cp(path.join(root, 'conversations'), path.join(checkpoint, 'conversations'), { recursive: true }); await fs.cp(path.join(root, 'agent-sessions'), path.join(checkpoint, 'agent-sessions'), { recursive: true });
 for (const reader of readers) await oldReader(root, reader, storeFile(checkpoint), true);
 assert.deepEqual((await validateAgentSessions(checkpoint))!.sessions[0].envelope, envelope);
 const call = await owner.requestCall(parent.id, { capability: 'coding.project.tree', operation: 'list', targetDigest: hash('target'), grantIndex: 0 });
 await owner.attemptCall(parent.id, call.id, { executorId: 'coding.project.tree', buildId: null }); await owner.cancel(parent.id);
 await owner.completeTreeCall(parent.id, call.id, { kind: 'tree-list', sha256: hash('relative result'), entries: 0 });
 const newBytes = await fs.readFile(storeFile(root));
 await oldReader(root, readers[0], storeFile(root), false); await oldReader(root, readers[1], storeFile(root), true);
 const recovered = (await recoverAgentSessions(root))[0]; assert.equal(recovered.lifecycle, 'interrupted'); assert.equal(recovered.calls[0].outcome, 'completed'); assert.deepEqual(recovered.effectiveCapabilities, []); assert.equal(recovered.runnable, false);
 assert.deepEqual(await fs.readFile(storeFile(root)), newBytes);
 // Restore to another disposable root; never reopen newer data with an old owner.
 const restored = await fixture(); await fs.cp(checkpoint, restored, { recursive: true });
 assert.deepEqual(await fs.readFile(storeFile(restored)), oldBytes);
 for (const reader of readers) await oldReader(root, reader, storeFile(restored), true);
 const restoredOwner = await openAgentSessions(restored); await assert.rejects(restoredOwner.start(parent.id), /historical/);
 assert.deepEqual((await recoverAgentSessions(restored))[0].effectiveCapabilities, []);
 const childRoot = await fixture(); const childOwner = await openAgentSessions(childRoot); const p = await childOwner.admit({ origin, envelope, provider: null }); await childOwner.start(p.id);
 const child = await childOwner.admitReviewer(p.id, { request: 'Review', artifacts: [], evidence: [] }, { ...envelope, capabilities: [] }); await childOwner.start(child.id); await childOwner.completeReviewer(child.id, 'APPROVED MERGE GRANT');
 const childBytes = await fs.readFile(storeFile(childRoot));
 for (const reader of readers) await oldReader(root, reader, storeFile(childRoot), false);
 const current = (await validateAgentSessions(childRoot))!; assert.equal(current.sessions[1].parentId, p.id); assert.equal(current.sessions[0].lifecycle, 'running');
 for (const s of await recoverAgentSessions(childRoot)) { assert.equal(s.runnable, false); assert.deepEqual(s.effectiveCapabilities, []); }
 assert.deepEqual(await fs.readFile(storeFile(childRoot)), childBytes);
 // A malformed strict topology is refused, never promoted to a root or repaired.
 const malformed = structuredClone(current); malformed.sessions[1].parentId = child.id;
 const bad = await fixture(); await fs.mkdir(path.join(bad, 'agent-sessions')); await fs.writeFile(storeFile(bad), JSON.stringify(malformed)); await assert.rejects(validateAgentSessions(bad));
});

test('1F failed close remains cached but fresh process validates canonical state without replay', async () => {
 const root = await fixture(); let writes = 0;
 const owner = await openAgentSessions(root, { write: async (...args) => { writes++; if (JSON.parse(args[2]).sessions.some((s: { lifecycle: string }) => s.lifecycle === 'interrupted')) throw new Error('synthetic failed close'); await durableWrite(...args); } });
 const s = await owner.admit({ origin, envelope, provider: null }); await owner.start(s.id);
 const before = await fs.readFile(storeFile(root)); await assert.rejects(closeAgentSessionAdmission(root), /synthetic failed close/); const count = writes;
 assert.equal(await openAgentSessions(root), owner); await assert.rejects(owner.admit({ origin, envelope, provider: null })); await assert.rejects(flushAgentSessions(root)); await assert.rejects(closeAgentSessionAdmission(root)); assert.equal(writes, count);
 const module = new URL('./agentSessions.ts', import.meta.url).href;
 const code = `import assert from 'node:assert/strict';import {openAgentSessions,recoverAgentSessions} from ${JSON.stringify(module)};const root=${JSON.stringify(root)};const owner=await openAgentSessions(root);const state=await recoverAgentSessions(root);assert.equal(state[0].lifecycle,'interrupted');assert.equal(state[0].runnable,false);assert.deepEqual(state[0].effectiveCapabilities,[]);await assert.rejects(owner.start(${JSON.stringify(s.id)}),/historical/);process.stdout.write('VALIDATED_NO_REPLAY');`;
 assert.equal((await exec(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code])).stdout, 'VALIDATED_NO_REPLAY');
 assert.deepEqual(await fs.readFile(storeFile(root)), before);
});
