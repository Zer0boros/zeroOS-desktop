// HISTORICAL / RETIRED as current qualification (2026-10-24).
// See docs/reports/engineering/2026-10-24-p2-boundary-script-disposition.md.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { mock } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RouteContext } from '../server/routes/types.js';
const home = process.env.HOME!;
assert.ok(home.startsWith('/private/tmp/zeroos-r012/'));
await fs.mkdir(home, { recursive: true });
const barrier = () => { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { release, promise }; };
let renameHold: ((from: string, to: string) => Promise<void>) | undefined;
let removeFailure = '';
let unwritable = '';
mock.module('node:fs/promises', { defaultExport: { ...fs,
  statfs: async () => ({ bsize: 4096, blocks: 100000, bavail: 50000 }),
  rename: async (from: string, to: string) => { await renameHold?.(from, to); return fs.rename(from, to); },
  access: async (target: string, mode?: number) => { if (target === unwritable) throw Object.assign(new Error('synthetic denied'), { code: 'EACCES' }); return fs.access(target, mode); },
  rm: async (target: string, options: Parameters<typeof fs.rm>[1]) => { if (target === removeFailure) throw new Error('synthetic cleanup failure'); return fs.rm(target, options); },
} });
mock.module('node:child_process', { namedExports: { spawn: () => { throw new Error('Real child forbidden'); }, execFile: () => { throw new Error('Host command forbidden'); } } });
function stub(name: string, namedExports: Record<string, unknown>) { mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports }); }
const noop = async () => {};
const valid = async () => ({ ok: true, count: 0, message: 'synthetic', checked: [] });
stub('ramPolice', { sample: async () => ({ policy: { heavyWorkAllowed: true } }), stopMonitor: () => {}, ensureMonitor: async () => ({ totalGb: 24, pressureLevel: 'normal', swap: { usedGb: 0 } }) });
stub('storageTelemetry', { storageTelemetry: { close: () => {}, start: noop, stop: noop } });
stub('modelProvider', { localMlxProvider: { status: () => ({ loaded: true, state: 'ready', model: 'synthetic', reasoningAvailable: true }), start: async () => ({ state: 'ready' }), load: async () => ({ loaded: true, state: 'ready', model: 'synthetic', reasoningAvailable: true }), stop: async () => ({ state: 'stopped', loaded: false }), cancel: noop } });
// Unrelated boot validators are synthetic; pointer, config, conversation/Recall
// writes, ordinary ownership, dispatch, lifecycle and markers remain production.
const { parseMemoryStore } = await import('../server/memory.js');
stub('memory', { parseMemoryStore, validateMemoryStore: valid, ensureMemoryService: valid, flushMemoryWrites: noop });
stub('continuity', { validateContinuityStore: valid, ensureContinuityService: valid, recordModelSeen: noop, flushContinuityWrites: noop });
const { prepareKnowledgeRelocation, validateKnowledgeAtRoot } = await import('../server/knowledge.js');
stub('knowledge', { validateKnowledgeStore: valid, ensureKnowledgeService: valid, flushKnowledgeWrites: noop, prepareKnowledgeRelocation, validateKnowledgeAtRoot });
stub('permissions', { ensurePermissionStore: noop, flushPermissionWrites: noop });
stub('deploymentGate', { ensureDeploymentStore: noop, flushDeploymentWrites: noop });
stub('codingAgent', { prepareForShutdown: noop, flushCodingWrites: noop });
stub('biovault', { bioVault: { flush: noop } }); stub('appleHealth', { appleHealth: { flush: noop } });
stub('assets', { assets: { flush: noop } }); stub('projects', { projects: { flush: noop } });
stub('lifecycleAudit', { lifecycleAudit: { append: noop, flush: noop } });
const config = await import('../server/config.js');
const roots = await import('../server/dataRoot.js');
const supervisor = await import('../server/supervisor.js');
const { ordinaryOperations } = await import('../server/ordinaryOperations.js');
const integrity = await import('../server/stateIntegrity.js');
const { dispatchRoutes } = await import('../server/routes/dispatch.js');
const { handle } = await import('../server/routes/dataRoot.js');
const conversations = await import('../server/routes/conversations.js');
const conversationService = await import('../server/conversations.js');
const lifecycle = await import('../server/routes/lifecycle.js');
type Response = { status: number; body: { ok?: boolean; error?: { code?: string }; data?: { dataRoot?: string; relocation?: { previousRoot: string } } } };
async function request(url: string, body: Record<string, unknown> = {}, method = 'POST') {
  let response!: Response;
  await dispatchRoutes({ req: { method } as IncomingMessage, res: {} as ServerResponse, url: new URL('http://fixture' + url), readJson: async () => body,
    sessionSecret: 'synthetic', streamUpload: async () => 0,
    sendJson: (_res, status, value) => { response = { status, body: value as Response['body'] }; },
  } as RouteContext, [handle, conversations.handle, lifecycle.handleTransitions, lifecycle.handleStatus]);
  return response;
}
let groups = 0; const pass = (name: string) => console.log(`PASS ${++groups}: ${name}`);
const old = path.join(home, 'old'), selected = path.join(home, 'selected');
await roots.create(old); await roots.create(selected); await config.writeConfig({ dataRoot: old });
const endpoints = ['/config/data-root', '/data-root/create', '/data-root/adopt', '/data-root/repair', '/data-root/move'];
const body = { path: selected, from: old, to: path.join(home, 'moved'), confirm: true };
const pointer = async () => (await config.readConfig()).dataRoot;
const busy = ordinaryOperations.acquire()!;
for (const endpoint of endpoints) assert.equal((await request(endpoint, body)).status, 409);
assert.equal(await pointer(), old); busy.release();
ordinaryOperations.openBackground(); const background = ordinaryOperations.acquireBackground()!;
for (const endpoint of endpoints) assert.equal((await request(endpoint, body)).status, 409);
background.release();
pass('all five OFF endpoints reject unfinished ordinary/background work without changing authority');

assert.equal((await request('/config/data-root', { path: path.join(home, 'missing') })).status, 400);
const unmarked = path.join(home, 'unmarked'); await fs.mkdir(unmarked);
assert.equal((await request('/config/data-root', { path: unmarked })).status, 400);
await fs.writeFile(path.join(unmarked, 'unrelated.txt'), 'synthetic');
assert.equal((await request('/data-root/create', { path: unmarked })).status, 400);
assert.equal((await request('/data-root/adopt', { path: unmarked })).status, 400);
assert.equal((await request('/data-root/repair', { path: unmarked })).status, 400);
const dangling = path.join(home, 'dangling'); await fs.symlink(path.join(home, 'absent'), dangling);
await assert.rejects(request('/config/data-root', { path: dangling }), /Dangling/);
assert.equal(await pointer(), old);
unwritable = selected; assert.equal((await request('/config/data-root', { path: selected })).status, 400); unwritable = '';
assert.equal(await pointer(), old);
const alias = path.join(home, 'alias'); await fs.symlink(selected, alias);
assert.equal((await request('/config/data-root', { path: alias })).status, 200); assert.equal(await pointer(), selected);
assert.equal((await request('/data-root/adopt', { path: selected })).status, 200);
await fs.rmdir(path.join(selected, 'library'));
assert.equal((await request('/config/data-root', { path: selected })).status, 400);
assert.equal((await request('/data-root/repair', { path: selected })).status, 200);
await fs.rmdir(path.join(selected, 'library')); await fs.symlink(path.join(old, 'library'), path.join(selected, 'library'));
assert.equal((await request('/config/data-root', { path: selected })).status, 400);
await fs.unlink(path.join(selected, 'library')); await fs.mkdir(path.join(selected, 'library'));
const created = path.join(home, 'created'); assert.equal((await request('/data-root/create', { path: created })).status, 200);
assert.equal(await pointer(), created);
pass('select/create/adopt/repair validate usable layout and canonical aliases; invalid/unwritable roots preserve authority');

const canonical = barrier(), writing = barrier(), indexing = barrier(), index = barrier();
renameHold = async (_from, to) => {
  if (to.endsWith('/conversations/user.json')) { writing.release(); await canonical.promise; }
  if (to.endsWith('/recall-index-user.json')) { indexing.release(); await index.promise; }
};
const chat = (id: string) => ({ id, title: 'synthetic', createdAt: 1, updatedAt: 1, messages: [{ id: 'm'+id, role: 'user', content: 'synthetic', createdAt: 1 }] });
const save = request('/conversations/save', { access: 'user', expectedRevision: 0, currentId: 'a', conversations: [chat('a')] });
await writing.promise;
assert.equal((await request('/config/data-root', { path: selected })).status, 409);
assert.equal(await pointer(), created); canonical.release(); assert.equal((await save).status, 200);
await indexing.promise;
assert.equal(ordinaryOperations.hasWork(), false);
assert.equal((await request('/config/data-root', { path: selected })).status, 409);
index.release(); await conversationService.flushConversationWrites(); renameHold = undefined;
assert.ok(await fs.readFile(path.join(created, 'conversations/user.json')));
pass('delayed real R04 canonical/Recall write pins old authority through completion');

const promotion = barrier(), promoting = barrier();
renameHold = async (_from, to) => { if (to === config.configFilePath()) { promoting.release(); await promotion.promise; } };
const transition = request('/config/data-root', { path: selected }); await promoting.promise;
let transitionWaited = false;
const waited = supervisor.waitForCurrentTransition().then(() => { transitionWaited = true; });
await Promise.resolve(); assert.equal(transitionWaited, false);
assert.equal(await pointer(), created);
for (const endpoint of endpoints) assert.equal((await request(endpoint, body)).status, 409);
for (const endpoint of ['/lifecycle/start', '/lifecycle/recover', '/bootstrap/start']) assert.equal((await request(endpoint)).status, 409);
supervisor.start(); supervisor.recover(); supervisor.stop(); assert.equal(supervisor.status().lifecycle, 'off');
assert.equal(ordinaryOperations.acquire(), null); assert.equal(ordinaryOperations.acquireBackground(), null);
assert.equal((await request('/conversations', {}, 'GET')).status, 409);
promotion.release(); assert.equal((await transition).status, 200); renameHold = undefined;
await waited; assert.equal(transitionWaited, true);
assert.equal(await pointer(), selected);
assert.equal((await request('/conversations/save', { access: 'user', expectedRevision: 0, currentId: 'b', conversations: [chat('b')] })).status, 200);
assert.match(await fs.readFile(path.join(selected, 'conversations/user.json'), 'utf8'), /"b"/);
assert.doesNotMatch(await fs.readFile(path.join(created, 'conversations/user.json'), 'utf8'), /"b"/);
await conversationService.flushConversationWrites();
pass('exclusive preparation/promotion blocks competing transitions, reads, writes and Start/Recover; later writes use new authority');

renameHold = async (_from, to) => { if (to === config.configFilePath()) throw new Error('synthetic promotion failure'); };
assert.equal((await request('/config/data-root', { path: created })).status, 500); renameHold = undefined;
assert.equal(await pointer(), selected); const reopened = ordinaryOperations.acquire(); assert.ok(reopened); reopened.release();
await fs.writeFile(config.configFilePath(), '{invalid');
assert.equal((await request('/data-root/create', { path: path.join(home, 'never-created') })).status, 500);
assert.equal(await fs.stat(path.join(home, 'never-created')).then(() => true, () => false), false);
await fs.writeFile(config.configFilePath(), JSON.stringify({ dataRoot: selected, layoutVersion: 1 }));
pass('configuration promotion failure and corrupt config preserve authority; no implicit repair');

const moved = path.join(home, 'moved'); removeFailure = selected;
const movedResult = await request('/data-root/move', { from: alias, to: moved, confirm: true });
assert.equal(movedResult.status, 200);
assert.equal(movedResult.body.data?.relocation?.previousRoot, selected);
assert.equal(await pointer(), moved); assert.ok(await fs.stat(selected)); assert.ok(await fs.stat(moved)); removeFailure = '';
pass('move retains previous root without invoking source removal after atomic publication');

// A read-only handler is pinned too, without acquiring ordinary write ownership.
const reading = barrier(), read = barrier();
const readRequest = dispatchRoutes({ req: { method: 'GET' }, res: {}, url: new URL('http://fixture/read-only') } as RouteContext, [async () => {
  const first = await pointer(); reading.release(); await read.promise; assert.equal(await pointer(), first); return true;
}]);
await reading.promise;
assert.equal((await request('/config/data-root', { path: created })).status, 409);
read.release(); await readRequest;
pass('an admitted read keeps a stable root across awaits without dirtying through an ordinary lease');

// Run actual lifecycle entry points with synthetic validators/runtime.
await integrity.markCleanShutdown('synthetic boot baseline'); supervisor.start(); await supervisor.waitForCurrentTransition();
assert.equal(supervisor.status().lifecycle, 'ready'); supervisor.beginAIRequest('synthetic');
assert.equal(supervisor.status().lifecycle, 'active');
for (const endpoint of endpoints) assert.equal((await request(endpoint, body)).status, 409);
supervisor.endAIRequest();
const held = ordinaryOperations.acquire()!; supervisor.stop();
assert.equal(supervisor.status().lifecycle, 'stopping');
for (const endpoint of endpoints) assert.equal((await request(endpoint, body)).status, 409);
held.release(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off');
ordinaryOperations.failFinalization('synthetic sticky finalization failure');
for (const endpoint of endpoints) assert.equal((await request(endpoint, body)).status, 409);
pass('all endpoints reject ACTIVE, STOPPING and OFF sticky failure through actual Supervisor lifecycle');
console.log(`COMPLETE ${groups} groups`);
