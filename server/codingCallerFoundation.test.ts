import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCodingStore } from './codingAgent.js';
import { parsePermissionStore } from './permissions.js';
const area = () => ({ version: 1, executions: [], evidence: [], access: [], checkJobs: [], resources: [], checkRecoveries: [] });
const base = () => ({ schemaVersion: 4, projects: [], tasks: [], workspaces: [], threads: [], writes: [], artifacts: [], reservations: [], recoverySlots: [], resolutions: [], threadExpiry: null, savedAt: 0 });
test('Coding V5 parses empty closed caller owner without migrating V4', () => {
    const v4 = base(), before = JSON.stringify(v4);
    assert.deepEqual(parseCodingStore(v4), v4);
    assert.equal(JSON.stringify(v4), before);
    const v5 = { ...base(), schemaVersion: 5, caller: area() };
    assert.deepEqual(parseCodingStore(v5), v5);
    assert.throws(() => parseCodingStore({ ...v5, caller: { ...area(), unknown: true } }));
    assert.throws(() => parseCodingStore({ ...v5, caller: { ...area(), checkJobs: [{}] } }));
});
test('PE V3 parses bounded new empty authority without extending V2 grants', () => {
    const v2 = { schemaVersion: 2, principal: 'local-owner', revision: 0, grants: [], workspaceGrants: [], savedAt: 0 };
    assert.deepEqual(parsePermissionStore(v2), v2);
    const v3 = { ...v2, schemaVersion: 3, callerGrants: [], callerDecisions: [] };
    assert.deepEqual(parsePermissionStore(v3), v3);
    assert.throws(() => parsePermissionStore({ ...v3, extra: true }));
});
test('new C5 and PE3 envelopes require savedAt and never fill it while reading', () => { const c = { ...base(), schemaVersion: 5, caller: area() }; delete (c as Partial<typeof c>).savedAt; assert.throws(() => parseCodingStore(c)); const p = { schemaVersion: 3, principal: 'local-owner', revision: 0, grants: [], workspaceGrants: [], callerGrants: [], callerDecisions: [] }; assert.throws(() => parsePermissionStore(p)); });
