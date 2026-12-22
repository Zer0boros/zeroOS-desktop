// MRE 217 source probe: model identity (#20, #23) and media (#53, #56). Synthetic data only; no model is loaded.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovedLocalModel } from './modelLibrary.js';
import { ModelLibraryError } from './modelLibrary.js';
import type { ModelProvider } from './modelProvider.js';
import type { RamPoliceStatus } from './ramPolice.js';
import { createRoleModelRuntime, createRoleModelSelection, type RoleModelLease } from './roleModels.js';
import { parseVisionImages } from './vision.js';

const gib = 1024 ** 3;
const signal = () => new AbortController().signal;
const scope = {access: 'user', conversationId: 'qa-chat-1', scopeKey: 'qa-scope'};
function approved(id: string, bytes = gib): ApprovedLocalModel {
  return {id, name: id, architecture: 'synthetic', parameters: null, quantizationBits: 4, contextTokens: 4096,
    sizeBytes: bytes, memoryBytes: bytes, modelPath: '/fixture/' + id, modelSnapshot: 'a'.repeat(40),
    modelFingerprint: id.padEnd(64, 'a'), locatorKind: 'approved-directory', revalidate: async () => {}};
}
const coder14 = approved('Coder-14B'), chat8 = approved('Chat-8B');

type Sel = {model: ApprovedLocalModel; source: 'assignment' | 'chat-override'; autoPick: boolean};
function selection(resolve: (role: string, conversationId?: string) => Sel | Error, picked: ApprovedLocalModel | null = null) {
  const opened: string[] = [], picks: string[] = [];
  const s = createRoleModelSelection({
    library: async () => ({resolveModelSelection: async (role: string, _a?: string, conversationId?: string) => {
      const r = resolve(role, conversationId); if (r instanceof Error) throw r; return r; }}) as never,
    open: async (model, _signal, coding): Promise<RoleModelLease> => {
      opened.push(model.id + (coding ? ':coding' : ':plain'));
      return {provider: {id: 'qa'} as unknown as ModelProvider, model, release: async () => {}};
    },
    pickTested: async model => { picks.push(model.id); return picked ? {model: picked, reason: 'Tested best for coding'} : null; },
  });
  return {s, opened, picks};
}

test('MRE-1: Coding 14B default opens exactly the assignment with "Default for coding" (auto-pick off)', async () => {
  const {s, opened, picks} = selection(() => ({model: coder14, source: 'assignment', autoPick: false}), chat8);
  const lease = await s.openRoleModel('coding', signal(), scope);
  assert.equal(lease.model?.id, 'Coder-14B');
  assert.equal(lease.reason, 'Default for coding');
  assert.deepEqual(opened, ['Coder-14B:coding']);
  assert.deepEqual(picks, []);
});

test('MRE-2: a per-chat override is used with "Chosen for this chat" and is never auto-picked away', async () => {
  const {s, opened, picks} = selection(() => ({model: chat8, source: 'chat-override', autoPick: true}), coder14);
  const lease = await s.openRoleModel('coding', signal(), scope);
  assert.equal(lease.model?.id, 'Chat-8B');
  assert.equal(lease.reason, 'Chosen for this chat');
  assert.deepEqual(picks, []);
  assert.deepEqual(opened, ['Chat-8B:coding']);
});

test('MRE-3: auto-pick on: the answer may use the tested model while the classifier keeps the assignment (known display divergence)', async () => {
  const {s, opened, picks} = selection(() => ({model: coder14, source: 'assignment', autoPick: true}), chat8);
  const answer = await s.openRoleModel('coding', signal(), scope);
  const routing = await s.openRoutingModel(signal(), scope);
  assert.equal(answer.model?.id, 'Chat-8B');
  assert.equal(answer.reason, 'Tested best for coding');
  assert.equal(routing.model?.id, 'Coder-14B');
  assert.deepEqual(picks, ['Coder-14B']);
  assert.deepEqual(opened, ['Chat-8B:coding', 'Coder-14B:plain']);
});

test('MRE-4: Chat never applies Coding auto-pick', async () => {
  const {s, opened, picks} = selection(() => ({model: chat8, source: 'assignment', autoPick: true}), coder14);
  const lease = await s.openRoleModel('chat', signal(), scope);
  assert.equal(lease.model?.id, 'Chat-8B');
  assert.equal(lease.reason, 'Default for chat');
  assert.deepEqual(picks, []);
  assert.deepEqual(opened, ['Chat-8B:plain']);
});

test('MRE-5: a missing or unavailable selection refuses with ModelLibraryError and opens nothing (no silent fallback)', async () => {
  for (const error of [new ModelLibraryError('Choose an approved model for coding in Settings.', undefined, 'missing', 'coding'),
    new ModelLibraryError('The selected model or its folder has changed. Choose an available model in Settings.', undefined, 'unavailable', 'coding')]) {
    const {s, opened} = selection(() => error, chat8);
    await assert.rejects(s.openRoleModel('coding', signal(), scope), {name: 'ModelLibraryError'});
    await assert.rejects(s.openRoutingModel(signal(), scope), {name: 'ModelLibraryError'});
    assert.deepEqual(opened, []);
  }
});

function fakeProvider(model: ApprovedLocalModel, log: string[], ready = false, failLoad = false) {
  let loaded = ready;
  const status: ModelProvider['status'] = () => ({model: model.name, modelPath: model.modelPath, modelSnapshot: model.modelSnapshot,
    loaded, state: loaded ? 'ready' : 'stopped', runtime: 'mlx-lm', reasoningAvailable: false, visionAvailable: false, imageAvailable: false});
  return {id: 'local-mlx', status,
    getCodingModelIdentity: () => ({...status(), modelFingerprint: model.modelFingerprint}),
    async load() { log.push('load ' + model.id); if (failLoad) throw new Error('synthetic load failure'); loaded = true; return status(); },
    async stop() { log.push('stop ' + model.id); loaded = false; return status(); },
    async chat() { log.push('chat ' + model.id); return {ok: true, text: 'qa', model: model.name, runtime: 'mlx-lm', mode: 'chat', thinkingHidden: false} as const; },
  } as unknown as ModelProvider;
}
function runtime(headroomGb: number, failLoad = false) {
  const log: string[] = [];
  const primaryModel = approved('Primary-9B');
  const rt = createRoleModelRuntime({primary: fakeProvider(primaryModel, log, true),
    makeProvider: model => fakeProvider(model, log, false, failLoad),
    sample: async () => ({headroomGb, policy: {heavyWorkAllowed: true, optionalLoadHeadroomGb: 2, emergencyReserveGb: 2}} as RamPoliceStatus),
    async retireCoding() { log.push('stop sidecar'); }, idleMs: 20});
  return {rt, log};
}

test('MRE-6: memory pressure refuses a cold 14B load clearly, before any load and without using another model', async () => {
  const {rt, log} = runtime(1);
  await assert.rejects(rt.open(approved('Coder-14B', 9 * gib), signal(), true), /enough available memory|swap|confirm/);
  assert.equal(log.filter(l => l.startsWith('load') || l.startsWith('chat')).length, 0);
});

test('MRE-7: an in-use resident model is not swapped for another selection', async () => {
  const {rt, log} = runtime(40);
  const held = await rt.open(coder14, signal(), false);
  await assert.rejects(rt.open(chat8, signal(), false), /already using another selected model/);
  assert.ok(!log.includes('stop Coder-14B'));
  assert.ok(!log.includes('load Chat-8B'));
  await held.release();
});

test('MRE-8: a failed load reports an error and does not answer with the primary model', async () => {
  const {rt, log} = runtime(40, true);
  await assert.rejects(rt.open(coder14, signal(), false), /could not be loaded/);
  assert.ok(!log.some(l => l.startsWith('chat')));
});

test('MRE-9: Vision input with the same filename and new content is a new image (digest and bytes follow content)', () => {
  const png = (tail: number) => 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([tail, tail, tail])]).toString('base64');
  const [first] = parseVisionImages([{name: 'qa-photo.png', dataUrl: png(1)}]);
  const [second] = parseVisionImages([{name: 'qa-photo.png', dataUrl: png(2)}]);
  assert.equal(first.name, second.name);
  assert.notEqual(first.sha256, second.sha256);
  assert.notEqual(first.dataUrl, second.dataUrl);
});

