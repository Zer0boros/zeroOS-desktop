// 69191 guard (Owner): only the image model is idle-unloaded. The main text/chat LLM is never unloaded or retired on
// a timer. Known, separate timers this guard allows (reported in NOTE-int-b69191): the secondary role model in
// roleModels.ts (45 s, a model chosen for a role that differs from the main model), the coding oMLX worker in
// omlx/runtime.ts (60 s, Coding only) and the semantic-recall helper in semanticRecall.ts (60 s, not an LLM).
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync, readdirSync, statSync} from 'node:fs';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import type {ApprovedLocalModel} from './modelLibrary.js';
import type {ModelProvider} from './modelProvider.js';
import type {RamPoliceStatus} from './ramPolice.js';
import {createRoleModelRuntime} from './roleModels.js';

const server = path.dirname(new URL(import.meta.url).pathname);
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === 'node_modules' ? [] : sources(full);
    return /\.ts$/.test(name) && !/\.(test|fixture)\.ts$/.test(name) ? [full] : [];
  });
}
/** Callback text of every setTimeout/setInterval, balanced to its closing parenthesis. */
function timerBodies(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/set(?:Timeout|Interval)\(/g)) {
    let depth = 1, index = match.index! + match[0].length;
    while (depth && index < text.length) { const c = text[index++]; if (c === '(') depth++; else if (c === ')') depth--; }
    out.push(text.slice(match.index!, index));
  }
  return out;
}

test('no server timer stops the main MLX runtime', () => {
  const mainStops = /localMlxProvider\.stop|stopAIRuntime|primary\.stop|stopApprovedModels|unload_capability|\.stop\(\s*\d/;
  for (const file of sources(server)) {
    for (const body of timerBodies(readFileSync(file, 'utf8'))) {
      assert.doesNotMatch(body, mainStops, `${path.relative(server, file)}: ${body.slice(0, 120)}`);
    }
  }
});

test('the only automatic unload in mlxRuntime is the image capability, and the main model cannot be unloaded by capability', () => {
  const runtime = readFileSync(path.join(server, 'mlxRuntime.ts'), 'utf8');
  const calls = [...runtime.matchAll(/(?<!function )unloadCapability\(\s*("[a-z]+"|[a-zA-Z]+)\s*\)/g)].map(m => m[1]);
  assert.deepEqual(calls.filter(arg => arg.startsWith('"')), ['"image"']);
  assert.match(runtime, /export type AIRuntimeCapability = "reasoning" \| "coding" \| "vision" \| "image";/,
    'no "main"/"chat" capability exists to unload');
  assert.match(runtime, /capability === "reasoning" \|\| capability === "coding"[\s\S]{0,200}cannot be unloaded independently/);
  const idle = runtime.slice(runtime.indexOf('const retireIdleImage'), runtime.indexOf('function trackImageWork'));
  assert.match(idle, /await unloadCapability\("image"\)/);
  assert.doesNotMatch(idle, /stopAIRuntime|retire\(|unloadCapability\("vision"\)/);
});

test('roleModels never stops the main provider when its idle timer fires', async () => {
  const log: string[] = [];
  const main: ApprovedLocalModel = {id:'main', name:'main', architecture:'synthetic', parameters:null, quantizationBits:4,
    contextTokens:4096, sizeBytes:1, memoryBytes:1, modelPath:'/fixture/main', modelSnapshot:'a'.repeat(40),
    modelFingerprint:'main'.padEnd(64, 'a'), locatorKind:'approved-directory', revalidate: async () => {}};
  const status = () => ({model:'main', modelPath:main.modelPath, modelSnapshot:main.modelSnapshot, loaded:true, state:'ready',
    runtime:'mlx-lm', reasoningAvailable:false, visionAvailable:false, imageAvailable:false});
  const primary = {id:'local-mlx', status, getCodingModelIdentity: () => ({...status(), modelFingerprint:main.modelFingerprint}),
    async load() { log.push('load'); return status(); }, async stop() { log.push('stop main'); return status(); }} as unknown as ModelProvider;
  const runtime = createRoleModelRuntime({primary, makeProvider: () => { throw new Error('no secondary'); },
    sample: async () => ({headroomGb:10, policy:{heavyWorkAllowed:true, optionalLoadHeadroomGb:2}} as RamPoliceStatus),
    async retireCoding() { log.push('stop sidecar'); }, idleMs:5});
  const lease = await runtime.open(main, new AbortController().signal);
  await lease.release();
  await wait(40);
  assert.deepEqual(log.filter(entry => entry === 'stop main'), []);
});
