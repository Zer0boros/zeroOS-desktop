// MRE 217 reproducer: a missing, unapproved or changed Vision model must be reported as unavailable (409), not as a server error (500).
// Synthetic data only; no model is loaded and no worker is started.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, {mock} from 'node:test';
import type {RouteContext} from './routes/types.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mre-vision409-'));
mock.module(new URL('./config.ts', import.meta.url).href, {namedExports: {...await import('./config.js'),
  configFilePath: () => path.join(root, 'config.json'), readConfig: async () => ({dataRoot: root})}});
mock.module(new URL('./supervisor.ts', import.meta.url).href, {namedExports: {
  canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => undefined, status: () => ({lifecycle: 'ready'})}});
let visionCalls = 0;
let visionFailure: Error | undefined;
mock.module(new URL('./modelProvider.ts', import.meta.url).href, {namedExports: {localMlxProvider: {
  status: () => ({state: 'ready', loaded: true, visionAvailable: true, imageAvailable: false}),
  vision: async () => {
    visionCalls++;
    if (visionFailure) throw visionFailure;
    return {ok: true, text: 'qa vision reply', model: 'qa-vision', runtime: 'mlx-vlm', mode: 'vision', thinkingHidden: false};
  },
}}});
const bindings = await import('./mediaModelBindings.js');
const {ModelLibraryError} = await import('./modelLibrary.js');
let refusal: Error | undefined;
bindings.bindMediaModelLibrary({
  captureMediaRequest: () => ({profile: undefined, check: () => { if (refusal) throw refusal; }}),
} as never);
const {generate: handle} = await import('./routes/aiRuntime.js');

const MISSING = 'Choose an approved Vision model in Settings → Models.';
const CHANGED = 'The selected model or its folder has changed. Choose an available model in Settings.';
const body = () => ({messages: [{role: 'user', content: 'What is in this picture?'}],
  images: [{name: 'qa-photo.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo='}]});
async function post() {
  let response: {status: number; body: any} | undefined;
  await handle({req: {method: 'POST'}, res: {}, url: new URL('http://synthetic/ai-runtime/vision'), sessionSecret: 'synthetic',
    readJson: async () => body(), sendJson: (_r: unknown, status: number, b: unknown) => { response = {status, body: b}; }} as unknown as RouteContext);
  return response!;
}
test.after(() => fs.rm(root, {recursive: true, force: true}));

for (const [label, message] of [['missing or unapproved', MISSING], ['changed or disconnected', CHANGED]] as const) {
  test('Vision model ' + label + ': refusal at request capture returns 409 ZEROOS-VISION-UNAVAILABLE with the same message', async () => {
    refusal = new ModelLibraryError(message); visionFailure = undefined;
    const before = visionCalls;
    const r = await post();
    assert.equal(visionCalls, before, 'no Vision inference starts');
    assert.equal(r.body.error.message, message, 'user-facing message unchanged');
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'ZEROOS-VISION-UNAVAILABLE');
  });
  test('Vision model ' + label + ': refusal from model resolution returns 409 ZEROOS-VISION-UNAVAILABLE with the same message', async () => {
    refusal = undefined; visionFailure = new ModelLibraryError(message);
    const r = await post();
    assert.equal(r.body.error.message, message, 'user-facing message unchanged');
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'ZEROOS-VISION-UNAVAILABLE');
  });
}

test('control: a runtime "Vision is unavailable" refusal stays 409 ZEROOS-VISION-UNAVAILABLE', async () => {
  refusal = undefined; visionFailure = new Error('Vision is unavailable: zeroOS has no verified local multimodal runtime for the configured model.');
  const r = await post();
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'ZEROOS-VISION-UNAVAILABLE');
});

test('control: an unrelated Vision failure stays 500 ZEROOS-VISION-002', async () => {
  refusal = undefined; visionFailure = new Error('Synthetic generation failure.');
  const r = await post();
  assert.equal(r.status, 500);
  assert.equal(r.body.code, 'ZEROOS-VISION-002');
});

test('control: an available Vision model still answers 200', async () => {
  refusal = undefined; visionFailure = undefined;
  const r = await post();
  assert.equal(r.status, 200);
  assert.equal(r.body.text, 'qa vision reply');
});


for (const code of ['STORE_CORRUPT', 'STORE_NEWER'] as const) {
  test('negative: a model-settings store refusal (' + code + ') stays 500 ZEROOS-VISION-002, directly and as a wrapped cause', async () => {
    const store = new ModelLibraryError('Model settings could not be read safely.', code);
    for (const failure of [store, Object.assign(new Error('local-mlx provider failed for vision: ' + store.message), {cause: store})]) {
      refusal = undefined; visionFailure = failure;
      const r = await post();
      assert.equal(r.status, 500);
      assert.equal(r.body.code, 'ZEROOS-VISION-002');
    }
    refusal = store; visionFailure = undefined;
    const captured = await post();
    assert.equal(captured.status, 500);
    assert.equal(captured.body.code, 'ZEROOS-VISION-002');
  });
}

