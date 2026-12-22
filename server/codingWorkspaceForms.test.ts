import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseWorkspaceFields, parseWorkspaceGrant, emptyWorkspaceFields, workspaceHash, WORKSPACE_LIMITS } from './codingWorkspaceForms.js';
test('A1/A2 closed fields and operation dimensions; malformed references refuse', () => {
 assert.deepEqual(parseWorkspaceFields(emptyWorkspaceFields()), emptyWorkspaceFields());
 assert.throws(() => parseWorkspaceFields({ ...emptyWorkspaceFields(), writes: [{}] }), /workspace/i);
 assert.throws(() => parseWorkspaceGrant({ id: 'bad', operations: ['delete'] }), /workspace/i);
});
test('R12 closed allocation bookkeeping and combined bytes reject malformed/unbounded forms', () => {
 const f = emptyWorkspaceFields(), turnId = `wu_${crypto.randomUUID()}`, sha256 = workspaceHash('x');
 const artifact = { sha256, bytes: 1, kind: 'new' as const, relative: `coding/tasks/workspace-artifacts/${sha256}` };
 // Run-11 v2 artifact representation remains readable, without migration on read.
 assert.deepEqual(parseWorkspaceFields({ ...f, artifacts: [artifact] }).artifacts, [artifact]);
 const present = { ...artifact, allocation: { turnId, state: 'present' } }; assert.equal(parseWorkspaceFields({ ...f, artifacts: [present] }).artifacts[0].allocation?.state, 'present');
 for (const allocation of [{ turnId, state: 'reserved' }, { turnId, state: 'lost' }, { turnId: 'bad', state: 'present' }, { turnId, state: 'present', extra: true }]) assert.throws(() => parseWorkspaceFields({ ...f, artifacts: [{ ...artifact, allocation }] }), /workspace/);
 const artifacts = Array.from({ length: WORKSPACE_LIMITS.canonicalBytes / WORKSPACE_LIMITS.fileBytes + 1 }, (_, n) => { const h = workspaceHash(String(n)); return { ...artifact, sha256: h, relative: `coding/tasks/workspace-artifacts/${h}`, bytes: WORKSPACE_LIMITS.fileBytes }; });
 assert.throws(() => parseWorkspaceFields({ ...f, artifacts }), /workspace/);
});
