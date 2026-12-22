import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCheckJob, parseCheckResource, checkJobSourceDigest, transitionCheckJob } from './codingDjobForms.ts';
import { callerId } from './callerContracts.ts';
const ref = (owner: 'coding' | 'runtime' | 'pe') => ({
    owner, id: callerId(), sha256: 'a'.repeat(64)
});
export function jobFixture() {
    return {
        kind: 'check-job' as const, version: 1 as const, id: callerId('cj'), turnId: callerId('wu'), executionId: callerId('ce'), sessionId: callerId('as'), incarnation: callerId('ai'), workspaceId: callerId('ws'), snapshotRef: ref('coding'), profileRef: ref('pe'), authorityRef: ref('runtime'), reservationId: callerId('ce'), producer: {
            pid: 2, sec: 1, usec: 0, pgid: 2, incarnation: callerId('ai'), helper: {
                path: '/private/tmp/helper', sha256: 'b'.repeat(64)
            }, observer: {
                path: '/private/tmp/helper', sha256: 'b'.repeat(64)
            }
        }, bootstrap: null, custody: null, release: null, resultRef: null, resourceRef: ref('coding'), state: 'reserved' as const, revision: 1
    };
}
test('closed job refuses fabricated custody/release and source digest excludes frontiers', () => {
    const j = jobFixture();
    assert.equal(parseCheckJob(j).state, 'reserved');
    assert.throws(() => parseCheckJob({
        ...j, state: 'custody_bound'
    }));
    assert.throws(() => parseCheckJob({
        ...j, extra: true
    }));
    const next = {
        ...j, state: 'bootstrap_bound' as const, revision: 2, bootstrap: {
            pid: 3, sec: 2, usec: 1, initialPgid: 2, helperSha: j.producer.helper.sha256, ackRevision: 2
        }
    };
    transitionCheckJob(j, next);
    assert.equal(checkJobSourceDigest(j), checkJobSourceDigest(next));
    assert.throws(() => transitionCheckJob(j, {
        ...next, workspaceId: callerId('ws')
    }));
});
test('resource rejects arbitrary paths and released-without-proof', () => {
    const j = jobFixture(), r = {
        kind: 'caller-resource', version: 1, id: j.resourceRef.id, turnId: j.turnId, jobId: j.id, purpose: 'check', parentIdentity: {
            path: '/private/tmp/private', dev: 1, ino: 2
        }, relativeNames: ['job', 'control'], rootIdentities: [], inputBytes: 0, generatedThreshold: 268435456, retainedBytes: 0, state: 'reserved', cleanupProofRef: null
    };
    assert.equal(parseCheckResource(r).state, 'reserved');
    assert.throws(() => parseCheckResource({
        ...r, relativeNames: ['../workspace']
    }));
    assert.throws(() => parseCheckResource({
        ...r, state: 'released'
    }));
});
