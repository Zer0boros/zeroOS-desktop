// HISTORICAL / RETIRED as current qualification (2026-10-24).
// See docs/reports/engineering/2026-10-24-p2-boundary-script-disposition.md.
// Dependency-free fake model/child fixtures; never import semanticRecall.test.ts.
import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import fs from 'node:fs/promises';
import * as crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable, Readable } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RouteContext } from '../server/routes/types.js';
import type { SemanticRecallSource } from '../server/semanticRecall.js';
import path from 'node:path';
import os from 'node:os';
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'r09-2-fixtures-'));
process.env.HOME = root;
process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR = path.join(root, 'models/synthetic');
function barrier() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }
const turn = () => new Promise<void>(r => setImmediate(r));
let renameHold: (() => Promise<void>) | undefined;
let hashHold: (() => Promise<void>) | undefined;
let available = true;
let writeFault = false;
let probes = 0;
// The Recall pin, read after the mocks below are installed (S6 gate K5).
let weightsHash = '';
let readyPin = { maxTokens: 0, encoder: '' };
mock.module('node:fs', { namedExports: { existsSync: () => { probes++; return available; }, createReadStream: () => Readable.from((async function* () { await hashHold?.(); yield 'synthetic-weights-only'; })()) } });
mock.module('node:crypto', { namedExports: { randomUUID: crypto.randomUUID, createHash: (algorithm: string) => {
 const original = crypto.createHash(algorithm); let synthetic = false;
 return { update(data: string | Buffer) { synthetic ||= String(data) === 'synthetic-weights-only'; original.update(data); return this; }, digest: (encoding: 'hex') => synthetic ? weightsHash : original.digest(encoding) };
} } });
mock.module('node:fs/promises', { defaultExport: { ...fs, rename: async (from: string, to: string) => {
 if (to.includes('semantic-index-')) { await renameHold?.(); if (writeFault) throw new Error('synthetic finalization failure'); }
 return fs.rename(from, to);
} } });
let autoReply = true, autoExit = true;
let written = barrier();
const children: FakeChild[] = [];
class FakeChild extends EventEmitter {
 stdout = new PassThrough(); stderr = new PassThrough(); exitCode: number | null = null;
 requests: Array<{ id: number; texts: string[] }> = []; kills: string[] = [];
 stdin = new Writable({ write: (chunk, _encoding, done) => {
  const input = JSON.parse(String(chunk)) as { id: number; texts: string[] }; this.requests.push(input); done(); written.release();
  if (autoReply) queueMicrotask(() => this.answer(input));
 } });
 answer(input = this.requests.at(-1)!) { this.stdout.write(JSON.stringify({ id: input.id, ok: true, dimension: 384, ...readyPin, vectors: input.texts.map(() => Array(384).fill(0)), embeddingDurationMs: 0 }) + '\n'); }
 exit(event = 'exit') { this.exitCode = 0; this.emit(event, 0, 'SIGTERM'); }
 kill(signal: string) { this.kills.push(signal); if (autoExit) queueMicrotask(() => this.exit()); return true; }
}
mock.module('node:child_process', { namedExports: { spawn: () => { const child = new FakeChild(); children.push(child); return child as unknown as ChildProcessWithoutNullStreams; } } });
const noop = async () => {};
const valid = async () => ({ ok: true, message: 'synthetic', checked: [], count: 0, sourceCount: 0 });
function stub(name: string, namedExports: Record<string, unknown>) { mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports }); }
stub('config', { readConfig: async () => { return { dataRoot: root, layoutVersion: 1 }; } });
stub('ramPolice', { sample: async () => ({ policy: { heavyWorkAllowed: true } }), stopMonitor: () => {}, ensureMonitor: async () => ({ totalGb: 24, pressureLevel: 'normal', swap: { usedGb: 0 } }) });
stub('dataRoot', { status: async () => ({ ok: true, data: { status: 'available', path: root } }) });
let seals = 0, codingDrains = 0, providerCancels = 0;
stub('stateIntegrity', { inspectPreviousSession: async () => ({ requiresRecovery: false, kind: 'first_run' }), markSessionRunning: noop, appendRecoveryLog: noop, markRecoveryValidated: async () => { seals++; }, markCleanShutdown: async () => { seals++; return { cleanShutdownAt: 'synthetic' }; }, sessionMarkerPath: () => root, recoveryLogPath: () => root });
// Real canonical conversations and lexical Recall are deliberately NOT mocked.
stub('memory', { validateMemoryStore: valid, ensureMemoryService: valid, flushMemoryWrites: noop });
stub('continuity', { validateContinuityStore: valid, ensureContinuityService: valid, recordModelSeen: noop, flushContinuityWrites: noop });
stub('knowledge', { validateKnowledgeStore: valid, ensureKnowledgeService: valid, flushKnowledgeWrites: noop });
stub('permissions', { ensurePermissionStore: noop, flushPermissionWrites: noop });
stub('deploymentGate', { ensureDeploymentStore: noop, flushDeploymentWrites: noop });
stub('codingAgent', { prepareForShutdown: async () => { codingDrains++; }, flushCodingWrites: noop });
stub('biovault', { bioVault: { flush: noop } }); stub('appleHealth', { appleHealth: { flush: noop } }); stub('projects', { projects: { flush: noop } });
stub('lifecycleAudit', { lifecycleAudit: { append: noop, flush: noop } }); stub('storageTelemetry', { storageTelemetry: { close: () => {}, start: noop, stop: noop } }); stub('assets', { assets: { flush: noop } });
const runtime = () => ({ state: 'ready', loaded: true, reasoningAvailable: true });
stub('modelProvider', { localMlxProvider: { status: runtime, start: async () => runtime(), load: async () => runtime(), stop: async () => ({ state: 'stopped', loaded: false }), cancel: () => { providerCancels++; } } });
const semantic = await import('../server/semanticRecall.js');
weightsHash = semantic.SEMANTIC_MODEL_METADATA.weightsSha256;
readyPin = { maxTokens: semantic.SEMANTIC_MODEL_METADATA.maxSeqLength, encoder: semantic.SEMANTIC_MODEL_METADATA.encoder };
const supervisor = await import('../server/supervisor.js');
const conversations = await import('../server/conversations.js');
const recall = await import('../server/conversationRecall.js');
const { handleTransitions } = await import('../server/routes/lifecycle.js');
const { shutdownForSignal } = await import('../server/signalShutdown.js');
const source = (id: string): SemanticRecallSource => ({ conversationId: 'chat', conversationTitle: 'Synthetic', messageId: id, content: 'synthetic content', role: 'user', createdAt: 1, fingerprint: id });
async function open() { await semantic.shutdownSemanticRuntime(); semantic.openSemanticAdmission(); }
async function boot() { supervisor.start(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'ready'); }
async function route(action: string) {
 await handleTransitions({ req: { method: 'POST' } as IncomingMessage, res: {} as ServerResponse, url: new URL(`http://synthetic/lifecycle/${action}`), sendJson: () => {}, readJson: async () => ({}), streamUpload: async () => 0, sessionSecret: 'synthetic' } as RouteContext);
}
test.after(async () => { await fs.rm(root, { recursive: true, force: true }); });

test('1 never-started/OFF admission declines without spawning or probing the model', async () => {
 const before = probes; await semantic.shutdownSemanticRuntime();
 assert.equal((await semantic.search('user', 'synthetic')).status.available, false);
 assert.equal((await semantic.indexWorkspace('user', [source('off')])).available, false);
 assert.equal(children.length, 0); assert.equal(probes, before);
});

test('2 work reserved before first await prevents shutdown success until settled', async t => {
 await open(); const entered = barrier(), release = barrier();
 hashHold = async () => { entered.release(); await release.promise; };
 const work = semantic.search('user', 'synthetic'); await entered.promise;
 t.mock.timers.enable({ apis: ['setTimeout'] });
 const failure = assert.rejects(semantic.shutdownSemanticRuntime(10), /Admitted semantic work/);
 t.mock.timers.tick(10); await failure;
 assert.throws(() => semantic.openSemanticAdmission(), /unresolved/);
 hashHold = undefined; release.release(); await work; await semantic.shutdownSemanticRuntime();
 assert.equal(children.length, 0);
});

test('2 active embedding, same-access index queue and other-access embedding queue all settle without late spawn', async () => {
 await open(); autoReply = false; written = barrier();
 const first = semantic.indexWorkspace('user', [source('active')]); const outcomes = [first.catch(e => e)]; await written.promise;
 const before = children.length;
 outcomes.push(semantic.indexWorkspace('user', [source('queued')]).catch(e => e));
 outcomes.push(semantic.indexWorkspace('advanced', [source('other-queue')]).catch(e => e));
 await turn(); await semantic.shutdownSemanticRuntime(); await Promise.all(outcomes);
 autoReply = true; assert.equal(children.length, before); assert.ok(children.at(-1)!.exitCode !== null);
 assert.equal((await semantic.search('user', 'late')).status.available, false);
});

test('2 delayed finalization remains owned; deadline failure then completion permits truthful retry', async t => {
 await open(); const entered = barrier(), release = barrier(); renameHold = async () => { entered.release(); await release.promise; };
 const work = semantic.rebuildIndex('user', [source('finalize')]); await entered.promise;
 t.mock.timers.enable({ apis: ['setTimeout'] });
 const failure = assert.rejects(semantic.shutdownSemanticRuntime(10), /Admitted semantic work/); t.mock.timers.tick(10); await failure;
 assert.throws(() => semantic.openSemanticAdmission(), /unresolved/);
 renameHold = undefined; release.release(); await work; await semantic.shutdownSemanticRuntime();
 const content = JSON.parse(await fs.readFile(path.join(root, 'conversations/semantic-index-user.json'), 'utf8'));
 assert.equal(content.entries[0].messageId, 'finalize');
});

test('3 unconfirmed TERM/KILL blocks success; late close permits retry without cached false or extra kill', async t => {
 await open(); await semantic.rebuildIndex('user', [source('retire')]); const old = children.at(-1)!;
 autoExit = false; t.mock.timers.enable({ apis: ['setTimeout'] });
 const failure = assert.rejects(semantic.shutdownSemanticRuntime(), /termination is not confirmed/);
 t.mock.timers.tick(2500); await turn(); t.mock.timers.tick(2500); await failure;
 assert.deepEqual(old.kills, ['SIGTERM', 'SIGKILL']); assert.throws(() => semantic.openSemanticAdmission(), /unresolved/);
 old.exit('close'); await semantic.shutdownSemanticRuntime(); assert.equal(old.kills.length, 2); autoExit = true;
});

test('4 idle retirement is confirmed and old events/timer cannot disturb a replacement', async t => {
 await open(); t.mock.timers.enable({ apis: ['setTimeout'] });
 await semantic.rebuildIndex('user', [source('idle')]); const old = children.at(-1)!;
 t.mock.timers.tick(60_000); await turn(); assert.equal(old.exitCode, 0);
 await semantic.rebuildIndex('user', [source('replacement')]); const fresh = children.at(-1)!; assert.notEqual(fresh, old);
 old.emit('error', new Error('old error')); old.emit('close'); old.answer();
 assert.equal(fresh.exitCode, null); assert.equal(fresh.kills.length, 0);
 await semantic.shutdownSemanticRuntime(); const count = children.length; t.mock.timers.tick(180_000); await turn(); assert.equal(children.length, count);
});

test('5 UI stop and signal close admission synchronously and retain recovery while required work is pending', async t => {
 await boot(); const entered = barrier(), release = barrier(); renameHold = async () => { entered.release(); await release.promise; };
 const work = semantic.rebuildIndex('user', [source('ui')]); await entered.promise;
 const before = seals; t.mock.timers.enable({ apis: ['setTimeout'] });
 await route('stop'); assert.equal((await semantic.indexWorkspace('admin', [source('declined')])).available, false);
 t.mock.timers.tick(5_000); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'recovery'); assert.equal(seals, before);
 const signalFailure = assert.rejects(shutdownForSignal(), /shutdown|OFF|off/i); t.mock.timers.tick(5_000); await signalFailure;
 supervisor.recover(); t.mock.timers.tick(5_000); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().recovery.state, 'failed'); assert.equal(seals, before);
 renameHold = undefined; release.release(); await work; t.mock.timers.reset();
 supervisor.stop(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off'); assert.equal(seals, before + 1); assert.ok(codingDrains > 0); assert.equal(providerCancels, 0);
});

test('5 restart uses the same drain; successful signal ends OFF and cannot resurrect optional work', async () => {
 await boot(); await semantic.rebuildIndex('user', [source('restart')]); const old = children.at(-1)!;
 await supervisor.restart(); assert.equal(old.exitCode, 0); assert.equal(supervisor.status().lifecycle, 'ready');
 await semantic.rebuildIndex('user', [source('post-restart')]); const current = children.at(-1)!; assert.notEqual(current, old);
 await shutdownForSignal(); assert.equal(supervisor.status().lifecycle, 'off'); assert.equal(current.exitCode, 0);
 assert.equal((await semantic.rebuildIndex('user', [source('late-derived')])).available, false);
});

test('5 unconfirmed child prevents a Supervisor seal; late exit permits recovery and lifecycle start', async t => {
 await boot(); await semantic.rebuildIndex('user', [source('unconfirmed-ui')]); const old = children.at(-1)!;
 autoExit = false; const before = seals; t.mock.timers.enable({ apis: ['setTimeout'] });
 supervisor.stop(); t.mock.timers.tick(2500); await turn(); t.mock.timers.tick(2500);
 await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'recovery'); assert.equal(seals, before);
 supervisor.recover(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().recovery.state, 'failed'); assert.equal(seals, before);
 old.exit(); autoExit = true; t.mock.timers.reset(); supervisor.recover(); await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().lifecycle, 'off'); assert.equal(seals, before + 1);
 assert.equal((await semantic.search('user', 'off')).status.available, false);
 await boot(); await semantic.rebuildIndex('user', [source('after-recovery')]); assert.notEqual(children.at(-1), old);
 await shutdownForSignal();
});

test('6 unavailable and closed semantic admission preserve lexical Recall and canonical save success', async () => {
 await open(); available = false; const count = children.length;
 assert.equal((await semantic.indexWorkspace('advanced', [source('missing')])).available, false); await semantic.shutdownSemanticRuntime();
 const saved = await conversations.saveWorkspace('admin', [{ id: 'canonical', title: 'synthetic content', createdAt: 1, updatedAt: 1, messages: [{ id: 'm', role: 'user', content: 'synthetic content retained', createdAt: 1 }] }], 'canonical', 0);
 await conversations.flushConversationWrites(); assert.equal(saved.revision, 1);
 const rebuilt = await recall.rebuildIndex('admin', saved.conversations); assert.ok(rebuilt.indexedMessages > 0);
 const found = await recall.search('admin', saved.conversations, 'synthetic', { scope: 'all' }); assert.ok(found.results.length > 0);
 assert.equal(children.length, count); available = true;
});

test('2 required index failure stays explicit and prevents a clean seal even after operation settles', async () => {
 await open(); writeFault = true;
 await assert.rejects(semantic.rebuildIndex('user', [source('fault')]), /finalization failed/);
 await assert.rejects(semantic.shutdownSemanticRuntime(), /finalization failed/);
 assert.throws(() => semantic.openSemanticAdmission(), /unresolved/);
 assert.equal((await fs.readdir(path.join(root, 'conversations'))).some(f => f.includes('.tmp-')), false);
});
