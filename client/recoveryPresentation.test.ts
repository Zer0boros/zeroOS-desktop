import assert from 'node:assert/strict';
import test from 'node:test';
import { recoveryItems, recoveryRemaining, recoveryScopes, visibleRecoveryItems,
  type RecoverySort } from '../src/lib/zeroos/recoveryPresentation.ts';
import { CLOCK_STATUS_UNAVAILABLE, recoveryTimingBlock } from '../src/lib/zeroos/recoveryClock.ts';
import type { Conversation, Project } from '../src/lib/zeroos/types.ts';

const project = (id: string, name: string, deletedAt: number, purgeAfter: number, state: Project['state'] = 'deleted'): Project => ({
  id, name, note: '', updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0,
  state, deletedAt, purgeAfter, beforeDeleteState: 'active', deletionReceipt: { members: [] },
});
const chat = (id: string, title: string, deletedAt: number, purgeAfter: number, projectId?: string): Conversation => ({
  id, title, createdAt: 1, updatedAt: 1, messages: [], state: 'deleted', deletedAt, purgeAfter,
  beforeDeleteState: 'active', projectId,
});

const projects = [project('p-1', 'Twin', 200, 2000), project('p-2', 'Twin', 0, 0, 'active'), project('p-3', 'Zed', 400, 4000)];
const items = recoveryItems(projects, {
  user: [chat('c-1', 'Alpha', 100, 1000, 'p-2')],
  advanced: [chat('c-2', 'Bravo', 300, 3000)],
  admin: [chat('c-3', 'Twin', 200, 2000, 'p-1')],
});
const keys = (sort: RecoverySort) => visibleRecoveryItems(items, 'all', '', sort).map(item => item.key);

test('recovery scope stays local for User and Advanced while Admin can inspect all three stores', () => {
  assert.deepEqual(recoveryScopes('user'), ['user']);
  assert.deepEqual(recoveryScopes('advanced'), ['advanced']);
  assert.deepEqual(recoveryScopes('admin'), ['user', 'advanced', 'admin']);
});

test('recovery rows use stable Project IDs even when Project names collide', () => {
  assert.equal(items.length, 5);
  assert.equal(items.find(item => item.key === 'chat:user:c-1')?.projectName, 'Twin');
  assert.equal(items.find(item => item.key === 'chat:user:c-1')?.projectId, 'p-2');
  assert.equal(items.find(item => item.key === 'chat:admin:c-3')?.projectId, 'p-1');
  assert.equal(items.filter(item => item.kind === 'project').length, 2);
});

test('effective deleted legacy members remain discoverable under their deleted Project', () => {
  const projected = recoveryItems([project('legacy-project', 'Legacy', 100, 1000)], {
    user: [{ ...chat('legacy-chat', 'Legacy chat', 100, 1000, 'legacy-project'), state: 'active',
      effectiveState: 'deleted' } as Conversation],
  });
  assert.equal(projected.find(item => item.key === 'chat:user:legacy-chat')?.projectId, 'legacy-project');
});

test('All/Chats/Projects and authorized title search filter recovery rows', () => {
  assert.equal(visibleRecoveryItems(items, 'all', '', 'soonest').length, 5);
  assert.deepEqual(visibleRecoveryItems(items, 'chat', '', 'soonest').map(item => item.kind), ['chat', 'chat', 'chat']);
  assert.deepEqual(visibleRecoveryItems(items, 'project', '', 'soonest').map(item => item.kind), ['project', 'project']);
  assert.deepEqual(visibleRecoveryItems(items, 'all', 'alpha', 'soonest').map(item => item.key), ['chat:user:c-1']);
});

test('all six sort modes use canonical dates and deterministic ID ties', () => {
  assert.deepEqual(keys('soonest'), ['chat:user:c-1', 'chat:admin:c-3', 'project:p-1', 'chat:advanced:c-2', 'project:p-3']);
  assert.deepEqual(keys('latest'), ['project:p-3', 'chat:advanced:c-2', 'chat:admin:c-3', 'project:p-1', 'chat:user:c-1']);
  assert.deepEqual(keys('name-asc'), ['chat:user:c-1', 'chat:advanced:c-2', 'chat:admin:c-3', 'project:p-1', 'project:p-3']);
  assert.deepEqual(keys('name-desc'), ['project:p-3', 'chat:admin:c-3', 'project:p-1', 'chat:advanced:c-2', 'chat:user:c-1']);
  assert.deepEqual(keys('recently-deleted'), ['project:p-3', 'chat:advanced:c-2', 'chat:admin:c-3', 'project:p-1', 'chat:user:c-1']);
  assert.deepEqual(keys('oldest-deleted'), ['chat:user:c-1', 'chat:admin:c-3', 'project:p-1', 'chat:advanced:c-2', 'project:p-3']);
});

test('remaining time derives from purgeAfter and never calls retained overdue content deleted', () => {
  const now = 1_000_000_000;
  assert.deepEqual(recoveryRemaining(now + 23 * 86_400_000, now), { text: '23 days left', tone: 'muted' });
  assert.deepEqual(recoveryRemaining(now + 6 * 86_400_000, now), { text: '6 days left', tone: 'warn' });
  assert.deepEqual(recoveryRemaining(now + 30 * 60_000, now), { text: '30 minutes left', tone: 'fail' });
  assert.deepEqual(recoveryRemaining(now - 1, now), { text: 'deletion pending', tone: 'fail' });
});

test('malformed clock status does not authorize a Restore attempt', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, data: {} }));
  assert.equal(await recoveryTimingBlock(), CLOCK_STATUS_UNAVAILABLE);
});
