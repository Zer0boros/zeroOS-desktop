import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as reviewer from './agentReviewer.js';
import * as permissions from './permissions.js';
test('Phase3 explicit Research review entry exists', () => {
  assert.equal(typeof Reflect.get(reviewer, 'runResearchReview'), 'function');
});
test('snapshot inspect is a distinct known PE action', async () => {
  const decision = await permissions.authorizeAtRoot('/missing/synthetic-phase3-root', 'coding.candidate.inspect' as permissions.PermissionAction, 'proj_missing');
  assert.notEqual(decision.reason, 'Unknown permission action.');
});
