import assert from 'node:assert/strict';
import { mock } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RouteContext, RouteHandler } from '../server/routes/types.js';
import type {HealthGenerationHooks} from '../server/appleHealth.js';
import type {AppleHealthChild} from '../server/appleHealthResources.js';
export { assert, mock, fs, path };
export const root = await fs.mkdtemp(path.join(os.tmpdir(), 'r16-boundary-'));
process.env.HOME = root;
process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR = path.join(root, 'models/synthetic');
export function barrier() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }
export const turn = () => new Promise<void>(r => setImmediate(r));
export const holds: { append?: (file: string, data: string) => Promise<void>; rename?: (from: string, to: string) => Promise<void>; flush?: () => Promise<void>; validation?: () => Promise<void> } = {};
mock.module('node:fs/promises', { defaultExport: { ...fs, appendFile: async (file: string, data: string, options: Parameters<typeof fs.appendFile>[2]) => { await holds.append?.(file, data); return fs.appendFile(file, data, options); }, rename: async (from: string, to: string) => { await holds.rename?.(from, to); return fs.rename(from, to); } } });
export function stub(name: string, namedExports: Record<string, unknown>) { mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports }); }
const noop = async () => {};
const valid = async () => { await holds.validation?.(); return { ok: true, message: 'synthetic', checked: [], count: 0, sourceCount: 0 }; };
stub('config', { writeConfig: async () => ({ dataRoot: root, layoutVersion: 1 }), readConfig: async () => ({ dataRoot: root, layoutVersion: 1 }) });
const dataRoot = await import('../server/dataRoot.js');
// Preserve the actual shared/exclusive root lease functions; fake only boot's probe.
stub('dataRoot', { ...dataRoot, status: async () => ({ ok: true, data: { status: 'available', path: root } }) });
stub('ramPolice', { sample: async () => ({ policy: { heavyWorkAllowed: true } }), stopMonitor: () => {}, ensureMonitor: async () => ({ totalGb: 24, pressureLevel: 'normal', swap: { usedGb: 0 } }) });
stub('semanticRecall', { closeSemanticAdmission: () => {}, openSemanticAdmission: () => {}, shutdownSemanticRuntime: noop, flushSemanticWrites: noop, status: async () => ({ available: false }), rebuildIndex: async () => ({ available: false }), indexWorkspace: async () => ({ available: false }) });
stub('memory', { validateMemoryStore: valid, ensureMemoryService: valid, flushMemoryWrites: async () => { await holds.flush?.(); } });
stub('continuity', { validateContinuityStore: valid, ensureContinuityService: valid, recordModelSeen: noop, flushContinuityWrites: noop });
// Real Knowledge GET initializes storage. Its Supervisor validation remains real.
stub('permissions', { ensurePermissionStore: noop, flushPermissionWrites: noop });
stub('deploymentGate', { ensureDeploymentStore: noop, flushDeploymentWrites: noop });
stub('codingAgent', { prepareForShutdown: noop, flushCodingWrites: noop });
const {createBioVaultService} = await import('../server/biovault.js');
const {createAppleHealthService} = await import('../server/appleHealth.js');
const healthHolds: {stage?: (stage: string) => Promise<void>} = {};
const healthControls: HealthGenerationHooks = {stage: async stage => {await healthHolds.stage?.(stage);}};
const bioVault = createBioVaultService(async () => root);
const appleHealth = createAppleHealthService(async () => root, healthControls);
stub('biovault', {bioVault}); stub('appleHealth', {appleHealth}); stub('projects', { projects: { flush: noop } });
stub('lifecycleAudit', { lifecycleAudit: { append: noop, flush: noop } }); stub('storageTelemetry', { storageTelemetry: { close: () => {}, start: noop, stop: noop } }); stub('assets', { assets: { flush: noop } });
const runtime = () => ({ state: 'ready', loaded: true, reasoningAvailable: true });
stub('modelProvider', { localMlxProvider: { status: runtime, start: async () => runtime(), load: async () => runtime(), stop: async () => ({ state: 'stopped', loaded: false }) } });
export const supervisor = await import('../server/supervisor.js');
export const integrity = await import('../server/stateIntegrity.js');
export const { dispatchRoutes } = await import('../server/routes/dispatch.js');
export const { handle: conversations } = await import('../server/routes/conversations.js');
export const { handle: knowledge } = await import('../server/routes/knowledge.js');
export const { handleTransitions, handleStatus } = await import('../server/routes/lifecycle.js');
export const { shutdownForSignal } = await import('../server/signalShutdown.js');
export async function boot() { supervisor.start(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'ready'); }
export async function request(url: string, body: Record<string, unknown> = {}, method = 'POST', handlers: RouteHandler[] = [handleStatus, handleTransitions, conversations, knowledge]) {
 const sent: Array<{ status: number; body: any }> = [];
 const context: RouteContext = { req: { method, headers: {} } as IncomingMessage, res: {} as ServerResponse, url: new URL('http://synthetic'+url), sessionSecret: 'synthetic', streamUpload: async () => 0, readJson: async () => body, sendJson: (_r, status, body) => { sent.push({ status, body }); } };
 await dispatchRoutes(context, handlers); return sent.at(-1)!;
}

const {handle: healthRoute} = await import('../server/routes/biovault.js');
const {ordinaryOperations} = await import('../server/ordinaryOperations.js');
let groups = 0;
const pass = (name: string) => console.log(`PASS ${++groups}: ${name}`);
const xml = '<HealthData><Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Synthetic Watch" unit="kg" value="79" startDate="2026-09-11 10:00:00 +0200"/></HealthData>';
async function upload(bytes: string | Buffer = xml, fileName = 'export.xml') {
 let code = 0;
 await dispatchRoutes({req: {method: 'POST', headers: {}} as IncomingMessage, res: {} as ServerResponse,
  url: new URL(`http://synthetic/biovault/apple-health?filename=${fileName}`), sessionSecret: 'synthetic',
  readJson: async () => ({}), streamUpload: async (_r, file) => {await fs.writeFile(file, bytes); return Buffer.byteLength(bytes);},
  sendJson: (_r, status) => {code = status;}}, [healthRoute]);
 return code;
}
try {
 await boot();
 await bioVault.saveWeight({weightKg: 80, date: '2026-09-10', measurementId: 'manual'});
 const before = await bioVault.status();
 healthHolds.stage = async stage => {if (stage === 'pointer-synced') throw new Error('synthetic unpublished generation');};
 await assert.rejects(upload(), /unpublished/);
 assert.deepEqual(await bioVault.status(), before);
 assert.equal((await appleHealth.status()).import, null);
 assert.equal(ordinaryOperations.hasWork(), false);
 pass('failed generation cannot propagate observations through production upload/dispatch');
 healthHolds.stage = undefined;
 assert.equal(await upload(), 200);
 const weights = (await bioVault.status()).weightObservations!;
 assert.equal(weights.find(o => o.source === 'apple_health')?.instant, '2026-09-11 10:00:00 +0200');
 pass('committed generation propagates R15 identity, source and precise instant');

 for (const boundary of ['daily', 'pointer-synced', 'cleanup']) {
  const entered = barrier(), release = barrier();
  healthHolds.stage = async stage => {if (stage === boundary) {entered.release(); await release.promise;}};
  const pending = upload(); await entered.promise;
  await request('/lifecycle/stop'); await turn();
  assert.equal(supervisor.status().lifecycle, 'stopping');
  assert.equal(ordinaryOperations.hasWork(), true);
  assert.equal((await integrity.inspectPreviousSession()).kind, 'dirty');
  assert.equal(await upload(), 409);
  release.release(); assert.equal(await pending, 200);
  healthHolds.stage = undefined;
  await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off');
  assert.equal((await integrity.inspectPreviousSession()).kind, 'clean');
  assert.equal(ordinaryOperations.hasWork(), false);
  pass(`actual Supervisor drains ${boundary} and BioVault propagation before clean seal`);
  await boot();
 }
 const beforePropagation = await bioVault.status();
 const oldImport = (await appleHealth.status()).import!.id;
 const recordAppleWeights = bioVault.recordAppleWeights;
 bioVault.recordAppleWeights = async () => {throw new Error('synthetic separate BioVault commit failure');};
 try {await assert.rejects(upload(), /separate BioVault/);} finally {bioVault.recordAppleWeights = recordAppleWeights;}
 assert.notEqual((await appleHealth.status()).import!.id, oldImport);
 assert.deepEqual(await bioVault.status(), beforePropagation);
 assert.equal(ordinaryOperations.hasWork(), false);
 pass('a later BioVault commit failure does not roll back committed Apple Health or fabricate propagated observations');

 class StalledChild extends EventEmitter implements AppleHealthChild {
  stdout = new PassThrough(); stderr = new PassThrough(); pid = 6262; exitCode: number | null = null;
  readonly signals: NodeJS.Signals[] = [];
  kill(signal: NodeJS.Signals = 'SIGTERM') {
   this.signals.push(signal); this.exitCode = 143; this.stdout.end(); this.stderr.end();
   queueMicrotask(() => this.emit('close', this.exitCode, signal)); return true;
  }
 }
 const childStarted = barrier(); let child: StalledChild | undefined;
 healthControls.limits = {importMs: 30, terminateGraceMs: 5, killGraceMs: 5};
 healthControls.spawnUnzip = () => {child = new StalledChild(); childStarted.release(); return child;};
 const bounded = upload(Buffer.from('PK\u0003\u0004'), 'export.zip');
 await childStarted.promise;
 await request('/lifecycle/stop'); await turn();
 assert.equal(supervisor.status().lifecycle, 'stopping');
 assert.equal(ordinaryOperations.hasWork(), true);
 await assert.rejects(bounded, /time limit/);
 assert.deepEqual(child?.signals, ['SIGTERM']);
 await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().lifecycle, 'off');
 assert.equal(ordinaryOperations.hasWork(), false);
 assert.equal((await integrity.inspectPreviousSession()).kind, 'clean');
 pass('actual Supervisor owns a stalled unzip request through bounded child settlement and staging cleanup');
 delete healthControls.limits; delete healthControls.spawnUnzip;
 await boot();

 healthHolds.stage = async stage => {if (stage === 'published') throw new Error('synthetic pointer sync uncertainty');};
 await assert.rejects(upload(), /sync uncertainty/);
 await request('/lifecycle/stop'); await supervisor.waitForCurrentTransition();
 assert.notEqual((await integrity.inspectPreviousSession()).kind, 'clean');
 assert.notEqual(supervisor.status().lifecycle, 'off');
 pass('post-rename unconfirmed durability remains a flush fault and blocks a clean seal');
 console.log(`R16/X04.2 boundary groups: ${groups}`);
} finally {
 healthHolds.stage = undefined;
 await fs.rm(root, {recursive: true, force: true});
}
