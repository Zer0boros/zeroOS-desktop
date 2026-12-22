// MRE 217 reproducer (#57): a missing, unapproved or changed Imagine model must be reported as unavailable (409), not as a server error (500).
// Synthetic data only; no model is loaded and no worker is started.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, {mock} from 'node:test';
import type {RouteContext} from './routes/types.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mre-imagine409-'));
mock.module(new URL('./config.ts', import.meta.url).href, {namedExports: {...await import('./config.js'),
  configFilePath: () => path.join(root, 'config.json'), readConfig: async () => ({dataRoot: root})}});
mock.module(new URL('./supervisor.ts', import.meta.url).href, {namedExports: {
  canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => undefined, status: () => ({lifecycle: 'ready'})}});
let imageCalls = 0;
let imageFailure: Error | undefined;
let imageSucceeds = false;
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
mock.module(new URL('./modelProvider.ts', import.meta.url).href, {namedExports: {localMlxProvider: {
  status: () => ({state: 'ready', loaded: true, visionAvailable: false, imageAvailable: true, imageProfile: 'flux2-klein-4b-4bit-mlx'}),
  image: async (_prompt: string, outputPath: string) => { imageCalls++; if (imageSucceeds) { await fs.mkdir(path.dirname(outputPath), {recursive: true}); await fs.writeFile(outputPath, PNG_1X1); return {ok: true, text: 'The image is ready.', model: 'qa-image', runtime: 'mflux', mode: 'image', thinkingHidden: false, width: 512, height: 512}; } throw imageFailure ?? new Error('Synthetic generation failure.'); },
}}});
const bindings = await import('./mediaModelBindings.js');
const {ModelLibraryError} = await import('./modelLibrary.js');
let refusal: Error | undefined;
bindings.bindMediaModelLibrary({
  captureMediaRequest: () => ({profile: 'flux2-klein-4b-4bit-mlx', check: () => { if (refusal) throw refusal; }}),
} as never);
const {generate: handle} = await import('./routes/aiRuntime.js');

const MISSING = 'Choose an approved Imagine model in Settings → Models.';
const CHANGED = 'The selected model or its folder has changed. Choose an available model in Settings.';
async function post() {
  let response: {status: number; body: any} | undefined;
  await handle({req: {method: 'POST'}, res: {}, url: new URL('http://synthetic/ai-runtime/image'), sessionSecret: 'synthetic',
    readJson: async () => ({prompt: 'A synthetic yellow square', width: 512, height: 512}),
    sendJson: (_r: unknown, status: number, b: unknown) => { response = {status, body: b}; }} as unknown as RouteContext);
  return response!;
}
async function generatedFiles() {
  return fs.readdir(path.join(root, 'assets', 'generated')).catch(() => [] as string[]);
}
test.after(() => fs.rm(root, {recursive: true, force: true}));

for (const [label, message] of [['missing or unapproved', MISSING], ['changed or missing files', CHANGED]] as const) {
  test('Imagine model ' + label + ': refusal before generation returns 409 ZEROOS-IMAGE-UNAVAILABLE with the same message', async () => {
    refusal = new ModelLibraryError(message); imageFailure = undefined;
    const before = imageCalls;
    const r = await post();
    assert.equal(imageCalls, before, 'no generation starts');
    assert.equal(r.body.error.message, message);
    assert.deepEqual(await generatedFiles(), [], 'no output file is left');
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'ZEROOS-IMAGE-UNAVAILABLE');
  });
  test('Imagine model ' + label + ': refusal from the runtime (wrapped cause) returns 409 ZEROOS-IMAGE-UNAVAILABLE', async () => {
    refusal = undefined;
    const cause = new ModelLibraryError(message);
    imageFailure = Object.assign(new Error('local-mlx provider failed for image: ' + message), {cause});
    const r = await post();
    assert.equal(r.body.error.message, 'local-mlx provider failed for image: ' + message);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'ZEROOS-IMAGE-UNAVAILABLE');
  });
}

for (const code of ['STORE_CORRUPT', 'STORE_NEWER'] as const) {
  test('negative: a model-settings store refusal (' + code + ') stays 500 ZEROOS-IMAGE-002', async () => {
    refusal = new ModelLibraryError('Model settings could not be read safely.', code); imageFailure = undefined;
    const r = await post();
    assert.equal(r.status, 500);
    assert.equal(r.body.code, 'ZEROOS-IMAGE-002');
  });
}

test('control: a runtime "Image Generation is unavailable" refusal stays 409', async () => {
  refusal = undefined; imageFailure = new Error('Image Generation is unavailable: zeroOS has no verified local diffusion runtime for the configured model.');
  const r = await post();
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'ZEROOS-IMAGE-UNAVAILABLE');
});

test('control: an unrelated generation failure stays 500 ZEROOS-IMAGE-002 and leaves no file', async () => {
  refusal = undefined; imageFailure = new Error('Synthetic generation failure.');
  const r = await post();
  assert.equal(r.status, 500);
  assert.equal(r.body.code, 'ZEROOS-IMAGE-002');
  assert.deepEqual(await generatedFiles(), []);
});


test('control: an available Imagine model still answers 200', async () => {
  refusal = undefined; imageFailure = undefined; imageSucceeds = true;
  try {
    const r = await post();
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
  } finally { imageSucceeds = false; }
});

for (const code of ['STORE_CORRUPT', 'STORE_NEWER'] as const) {
  test('negative: a model-settings store refusal (' + code + ') arriving as a wrapped cause stays 500 ZEROOS-IMAGE-002', async () => {
    refusal = undefined;
    const store = new ModelLibraryError('Model settings could not be read safely.', code);
    imageFailure = Object.assign(new Error('local-mlx provider failed for image: ' + store.message), {cause: store});
    const r = await post();
    assert.equal(r.status, 500);
    assert.equal(r.body.code, 'ZEROOS-IMAGE-002');
  });
}
