import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { mock } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RouteContext, RouteHandler } from '../server/routes/types.js';

const root = process.env.HOME!;
assert.ok(root.startsWith('/private/tmp/zeroos-x09-1/'));
let failProjectPromotion = false;
mock.module('node:fs/promises', { defaultExport: {
  ...fs,
  rename: async (from: string, to: string) => {
    if (failProjectPromotion && to.endsWith('/projects/index.json')) throw new Error('synthetic project promotion failure');
    return fs.rename(from, to);
  },
} });
mock.module('node:child_process', { namedExports: {
  spawn: () => { throw new Error('Production worker launch forbidden'); },
  execFile: () => { throw new Error('Host command forbidden'); },
} });

const { createAssetsService } = await import('../server/assets.js');
const { createProjectsService } = await import('../server/projects.js');
const assets = createAssetsService(async () => root);
const projects = createProjectsService(async () => root);
function stub(name: string, namedExports: Record<string, unknown>) {
  mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports });
}
const noop = async () => {};
const valid = async () => ({ ok: true, count: 0, sourceCount: 0, message: 'synthetic', checked: [], issues: [] });
stub('config', { readConfig: async () => ({ dataRoot: root, layoutVersion: 1 }), writeConfig: async () => ({ dataRoot: root, layoutVersion: 1 }) });
stub('dataRoot', { status: async () => ({ ok: true, data: { status: 'available', path: root } }), create: async () => ({ ok: true, data: { status: 'available', path: root } }), acquireDataRootMutation: () => () => {}, beginDataRootTransition: () => null, changeAuthority: async () => ({ ok: false }) });
stub('semanticRecall', { closeSemanticAdmission: () => {}, openSemanticAdmission: () => {}, shutdownSemanticRuntime: noop, flushSemanticWrites: noop, status: async () => ({ available: false }) });
stub('conversations', { validateConversationStore: valid, ensureConversationService: valid, flushConversationWrites: noop });
stub('memory', { validateMemoryStore: valid, ensureMemoryService: valid, flushMemoryWrites: noop });
stub('continuity', { validateContinuityStore: valid, ensureContinuityService: valid, recordModelSeen: noop, flushContinuityWrites: noop });
stub('knowledge', { validateKnowledgeStore: valid, ensureKnowledgeService: valid, flushKnowledgeWrites: noop });
stub('permissions', { ensurePermissionStore: noop, flushPermissionWrites: noop });
stub('deploymentGate', { ensureDeploymentStore: noop, flushDeploymentWrites: noop });
stub('codingAgent', { prepareForShutdown: noop, flushCodingWrites: noop });
stub('biovault', { bioVault: { flush: noop } });
stub('appleHealth', { appleHealth: { flush: noop } });
stub('assets', { assets });
stub('projects', { projects });
stub('lifecycleAudit', { lifecycleAudit: { append: noop, flush: noop, list: async () => [] } });
stub('storageTelemetry', { storageTelemetry: { close: () => {}, start: noop, stop: noop } });
stub('ramPolice', { sample: async () => ({ policy: { heavyWorkAllowed: true } }), stopMonitor: () => {}, ensureMonitor: async () => ({ totalGb: 24, pressureLevel: 'normal', swap: { usedGb: 0 } }) });
const runtime = () => ({ state: 'ready', model: 'synthetic', loaded: true, reasoningAvailable: true });
stub('modelProvider', { localMlxProvider: { status: runtime, start: async () => runtime(), load: async () => runtime(), stop: async () => ({ state: 'stopped', loaded: false }), cancel: noop } });

const integrity = await import('../server/stateIntegrity.js');
const supervisor = await import('../server/supervisor.js');
const { dispatchRoutes } = await import('../server/routes/dispatch.js');
const lifecycle = await import('../server/routes/lifecycle.js');

type Sent = { status: number; body: any };
const projectHandler: RouteHandler = async ({ req, res, url, readJson, sendJson }) => {
  if (req.method === 'GET' && url.pathname === '/synthetic/projects') {
    sendJson(res, 200, { ok: true, data: await projects.list() });
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/synthetic/projects') {
    const body = await readJson(req);
    sendJson(res, 201, { ok: true, data: await projects.create(body) });
    return true;
  }
  if (req.method === 'PATCH' && url.pathname === '/synthetic/projects/p_original') {
    const body = await readJson(req);
    sendJson(res, 200, { ok: true, data: await projects.update('p_original', body) });
    return true;
  }
  return false;
};
async function request(url: string, body: Record<string, unknown> = {}, method = 'POST') {
  let sent!: Sent;
  const context: RouteContext = {
    req: { method, headers: {} } as IncomingMessage,
    res: {} as ServerResponse,
    url: new URL('http://synthetic' + url),
    sessionSecret: 'synthetic',
    readJson: async () => body,
    streamUpload: async () => 0,
    sendJson: (_res, status, value) => { sent = { status, body: value }; },
  };
  await dispatchRoutes(context, [lifecycle.handleTransitions, projectHandler]);
  return sent;
}
async function boot() {
  assert.equal((await request('/lifecycle/start')).status, 202);
  await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'ready');
}
let groups = 0;
const pass = (message: string) => console.log(`PASS ${++groups}: ${message}`);

await integrity.markCleanShutdown('synthetic baseline');
await projects.create({ id: 'p_original', name: 'Original' });
await boot();
failProjectPromotion = true;
await assert.rejects(request('/synthetic/projects/p_original', { name: 'Rejected' }, 'PATCH'), /synthetic project promotion failure/);
failProjectPromotion = false;
const readAfterFailure = await request('/synthetic/projects', {}, 'GET');
assert.equal(readAfterFailure.status, 200);
assert.equal(readAfterFailure.body.data.projects[0].name, 'Original');
await assert.rejects(projects.flush(), /synthetic project promotion failure/);
assert.equal((await request('/synthetic/projects', { id: 'p_later', name: 'Later' })).status, 201);
await projects.flush();
assert.equal((await request('/lifecycle/stop')).status, 202);
await supervisor.waitForCurrentTransition();
assert.equal(supervisor.status().lifecycle, 'off');
assert.equal((await integrity.inspectPreviousSession()).kind, 'clean');
pass('failed route mutation stays visible while canonical reads work; later admitted write clears failure and permits clean Stop');

await boot();
failProjectPromotion = true;
await assert.rejects(request('/synthetic/projects/p_original', { name: 'Still rejected' }, 'PATCH'), /synthetic project promotion failure/);
failProjectPromotion = false;
assert.equal((await request('/lifecycle/stop')).status, 202);
await supervisor.waitForCurrentTransition();
assert.equal(supervisor.status().lifecycle, 'recovery');
assert.equal((await integrity.inspectPreviousSession()).kind, 'dirty');
assert.equal((await request('/synthetic/projects', { id: 'p_blocked', name: 'Blocked' })).status, 409);
assert.equal((await request('/lifecycle/recover')).status, 202);
await supervisor.waitForCurrentTransition();
assert.equal(supervisor.status().lifecycle, 'recovery');
assert.equal((await integrity.inspectPreviousSession()).kind, 'dirty');
await projects.create({ id: 'p_repaired', name: 'Controlled repair' });
await projects.flush();
assert.equal((await request('/lifecycle/recover')).status, 202);
await supervisor.waitForCurrentTransition();
assert.equal(supervisor.status().lifecycle, 'off');
assert.equal((await integrity.inspectPreviousSession()).kind, 'clean');
pass('unresolved persistence blocks Stop and Recovery seals; a genuine later canonical write permits truthful recovery');
console.log(`COMPLETE ${groups} groups`);
